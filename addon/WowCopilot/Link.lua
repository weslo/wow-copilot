-- wow-copilot bridge: the two file lanes.
--
-- Out: C_Log.LogMessage writes to Logs\General.log. The client only writes its log buffer to
--      disk once it holds 48 KiB, so every batch of messages is followed by filler.
-- In:  the helper writes Lua into the next unused slot addon (WowCopilot_Slot_NNNN) and the
--      bridge loads it with C_AddOns.LoadAddOn. A slot loads once per interface session, and
--      the bridge cannot see whether a slot holds anything without loading it. So it loads
--      slots on a timer: often while a conversation is going on, rarely when idle.

local _, ns = ...
local B = ns.B
local Json = B.Json

local L = {
    seq = 0,            -- messages sent this session
    cursor = 0,         -- slots loaded this session
    lastCommand = 0,    -- highest command id run this session
    inbox = {},
    bytes = 0,          -- log bytes written this session
    state = "off",      -- off | dormant | active | parked | exhausted | broken
    generation = 0,
    knocks = {},
}
B.link = L

-- How often slots are loaded. Every load uses up a slot, so the bridge loads often only when
-- a command is likely. After a message the next load comes `first` seconds later, and each
-- gap is `growth` times the one before, up to a cap: { quiet for less than this many seconds,
-- longest gap }. Past the last cap, or before any helper has been heard, it is `dormant`.
-- The helper works out from the same numbers how far the bridge can have got.
L.timing = { first = 1, growth = 1.3, caps = { { 180, 5 }, { 600, 10 } }, dormant = 30 }
L.quietLoads = 0                    -- slots loaded since the last message in either direction
L.reserve = math.min(100, math.floor(B.ring / 10)) -- slots kept back from idle polling
L.budget = B.budgetMB * 1024 * 1024 -- log bytes per session before the bridge goes quiet

local CHUNK = 3800                  -- hex digits per log line; the client cuts lines near 4,089 bytes
local MAX_MESSAGE = 256 * 1024      -- bytes of JSON in one message; twice that in the log
local FILLER = "WCPF" .. string.rep("0", 3996)
local FILLER_LINES = 13             -- 13 x 4,000 bytes is more than the 49,152-byte flush threshold

local arm -- defined under "Timing"

-- A message went out or a command came in: the quick loads start over.
local function touch()
    L.lastActivity = GetTime()
    L.quietLoads = 0
end

---------------------------------------------------------------------------
-- Out

local function adler32(s)
    local a, b = 1, 0
    local len = #s
    local i = 1
    while i <= len do
        local j = math.min(i + 1023, len)
        local bytes = { s:byte(i, j) }
        for k = 1, #bytes do
            a = a + bytes[k]
            b = b + a
        end
        a = a % 65521
        b = b % 65521
        i = j + 1
    end
    return string.format("%04x%04x", b, a)
end

local HEX = {}
for i = 0, 255 do HEX[string.char(i)] = string.format("%02x", i) end

local function rawlog(line)
    local fn = C_Log and C_Log.LogMessage
    if type(fn) ~= "function" then return false end
    L.bytes = L.bytes + #line + 32
    return (pcall(fn, line))
end

function L.remaining()
    return math.max(0, B.ring - L.cursor)
end

function L.flush()
    if not L.needFlush then return end
    L.needFlush = false
    for _ = 1, FILLER_LINES do rawlog(FILLER) end
end

-- Writes one message to the log. Everything written in the same frame shares one filler.
local function emit(kind, data)
    L.seq = L.seq + 1
    local json = Json.encode({
        v = B.protocol, t = kind, s = B.session, q = L.seq, c = L.cursor, a = L.lastCommand,
        e = time(), d = data,
    })
    if #json > MAX_MESSAGE then
        -- No single answer may flood the log. The helper gets a short one that says so.
        local size = math.floor(#json / 1024)
        local short = { tooLarge = size }
        if kind == "reply" and type(data) == "table" then
            short = { id = data.id, kind = data.kind, ok = false, stage = "bridge",
                error = "the answer was too large to send (" .. size .. " KB). Ask for less at a time." }
        end
        json = Json.encode({
            v = B.protocol, t = kind, s = B.session, q = L.seq, c = L.cursor, a = L.lastCommand,
            e = time(), d = short,
        })
    end
    local sum = adler32(json)
    local hex = json:gsub(".", HEX)
    local parts = math.max(1, math.ceil(#hex / CHUNK))
    for i = 1, parts do
        rawlog(string.format("WCP2 %s %d %d/%d %s %s", B.session, L.seq, i, parts,
            hex:sub((i - 1) * CHUNK + 1, i * CHUNK), sum))
    end
    touch()
    -- A message sent between two loads (an answer that had to wait, say) restarts the timer too.
    if not L.inPoll and (L.state == "active" or L.state == "dormant" or L.state == "parked") then
        L.state = "active"
        arm()
    end
    if not L.needFlush then
        L.needFlush = true
        B.after(0, L.flush)
    end
end

-- Sends a message, unless the bridge is switched off or has used up its log budget.
function L.send(kind, data)
    if not B.enabled() then return false end
    if L.bytes > L.budget then
        if not L.overBudget then
            L.overBudget = true
            -- One last word, so the helper can tell the player why the game went quiet.
            emit("note", { budget = "exhausted", megabytes = math.floor(L.bytes / 1048576) })
            B.say("the log budget for this session is used up. Reload the interface to continue.")
        end
        return false
    end
    emit(kind, data)
    return true
end

function L.hello(why, extra)
    local data = {
        why = why, bridge = B.version, install = B.install, ring = B.ring,
        timing = L.timing, reserve = L.reserve, combat = B.inCombat(),
        build = { n = 4, GetBuildInfo() }, up = math.floor(GetTime() - B.loadedAt),
    }
    if type(extra) == "table" then
        for k, v in pairs(extra) do data[k] = v end
    end
    L.lastHelloAt = time()
    return L.send("hello", data)
end

---------------------------------------------------------------------------
-- In

-- Every slot file calls this, with its own number and whatever the helper put in it.
function WowCopilot_Receive(n, payload)
    -- Only the slot that is being loaded right now is heard. A call at any other time does
    -- not come from a slot file.
    if n ~= L.expecting then
        B.count("strayCalls")
        return
    end
    L.inbox[#L.inbox + 1] = { n = n, payload = payload }
end

local function slotName(n)
    return string.format("WowCopilot_Slot_%04d", n)
end

local LoadAddOnFn = (C_AddOns and C_AddOns.LoadAddOn) or LoadAddOn
local getCVar = (C_CVar and C_CVar.GetCVar) or GetCVar

-- A guess at "the game is in the background": the frame rate sits at the background limit.
-- Addons cannot ask whether the window has focus.
local function lowFrameRate()
    local limit = tonumber(getCVar("maxFPSBk") or "")
    return getCVar("useMaxFPSBk") == "1" and limit ~= nil and GetFramerate() <= limit + 2
end

local function handle(payload)
    if payload.v ~= B.protocol and payload.knock == nil then
        -- A helper that speaks another version of the protocol: the plugin was updated and the
        -- bridge was not, or the other way round. Every version does two things for any other,
        -- so that the two can find out about each other and get back in step: it answers a knock
        -- with a hello (below), and it shows its reload button when asked. Nothing else is run.
        local ask = payload.s == B.session and type(payload.reload) == "table" and payload.reload or nil
        if ask then
            if ask.id ~= L.reloadAsked then
                L.reloadAsked = ask.id
                touch()
                B.ui.showReload(type(ask.reason) == "string" and ask.reason or nil)
            end
        elseif not L.versionMismatch then
            L.versionMismatch = payload.v
            emit("note", { versionMismatch = B.text(payload.v, 20), speaks = B.protocol })
        end
        return
    end
    if payload.knock ~= nil then
        -- A helper that does not know this session yet. Answer each knock once, and only a
        -- fresh one: slot files outlive the helper that wrote them.
        local id = tostring(payload.knock)
        local fresh = type(payload.wall) == "number" and math.abs(time() - payload.wall) <= 180
        -- A knock written before this session's last hello has been answered by that hello.
        local answered = fresh and L.lastHelloAt ~= nil and payload.wall < L.lastHelloAt
        if fresh and not answered and not L.knocks[id] then
            L.knocks[id] = true
            L.wake("knock")
        end
        return
    end
    if payload.s ~= B.session or type(payload.cmds) ~= "table" then return end
    for i = 1, #payload.cmds do
        local cmd = payload.cmds[i]
        if type(cmd) == "table" and type(cmd.id) == "number" and cmd.id > L.lastCommand then
            L.lastCommand = cmd.id
            touch()
            if L.state ~= "active" then L.state = "active" end
            if type(cmd.exp) == "number" and time() > cmd.exp then
                -- The helper stopped waiting for this one long ago. Running it now would surprise
                -- everyone. Saying so tells the helper which command number is used up.
                B.count("expired")
                L.send("note", { expired = cmd.id })
            else
                B.commands.run(cmd)
            end
        end
    end
end

-- Loads the next slot. Returns false when the ring cannot be used any more.
function L.poll()
    if L.cursor >= B.ring then
        L.state = "exhausted"
        if L.seq > 0 and not L.saidExhausted then
            L.saidExhausted = true
            B.say("every slot of this session is used. Reload the interface to let Claude Code reach the game again.")
        end
        return false
    end
    L.cursor = L.cursor + 1
    local n = L.cursor
    local combat, lowFps = B.inCombat(), lowFrameRate()
    local before = #L.inbox
    L.expecting = n
    local ok, loaded, reason = pcall(LoadAddOnFn, slotName(n))
    L.expecting = nil
    local item = L.inbox[before + 1]
    for i = #L.inbox, before + 1, -1 do L.inbox[i] = nil end
    local ran = item ~= nil and item.n == n

    B.count("polls")
    if ran then B.count("pollsRan") end
    if combat then
        B.count("combatPolls")
        if ran then B.count("combatPollsRan") end
    end
    if lowFps then
        B.count("lowFpsPolls")
        if ran then B.count("lowFpsPollsRan") end
    end

    if not ran then
        L.lastFailure = { slot = n, combat = combat, error = (not ok) and B.text(loaded, 200) or nil,
            reason = ok and B.text(reason, 60) or nil, loaded = ok and loaded or nil }
        if ok and loaded == false and (reason == "MISSING" or reason == "DISABLED") then
            -- The ring on disk is smaller than the bridge was told, or the player switched
            -- the slots off in the AddOns list. Loading more would only use them up.
            L.state = "broken"
            return false
        end
        return true
    end
    if type(item.payload) == "table" then handle(item.payload) end
    return true
end

---------------------------------------------------------------------------
-- Timing

local function nextDelay()
    local T = L.timing
    if L.state == "active" then
        local quiet = GetTime() - (L.lastActivity or 0)
        for i = 1, #T.caps do
            if quiet < T.caps[i][1] then return math.min(T.first * T.growth ^ L.quietLoads, T.caps[i][2]) end
        end
        L.state = "dormant"
    end
    return T.dormant
end

arm = function()
    L.generation = L.generation + 1
    local generation = L.generation
    B.after(nextDelay(), function()
        if generation ~= L.generation then return end
        if not B.enabled() or (L.state ~= "active" and L.state ~= "dormant") then return end
        if L.state == "dormant" and L.remaining() <= L.reserve then
            L.state = "parked"
            return
        end
        L.quietLoads = L.quietLoads + 1
        L.inPoll = true
        local ok, more = pcall(L.poll)
        L.inPoll = false
        -- A fault in one load must not end the loading: the next slot is tried as usual.
        if not ok then more = L.cursor < B.ring end
        if more then arm() end
    end)
end

-- Starts loading slots. "dormant" waits for a helper to show up; "active" expects one.
function L.start(state)
    if B.ring <= 0 or not B.enabled() then
        L.state = "off"
        return
    end
    if L.cursor >= B.ring then
        L.state = "exhausted"
        return
    end
    L.state = state
    touch()
    arm()
end

function L.stop()
    L.generation = L.generation + 1
    L.state = "off"
end

-- Says hello on the log and loads slots at the fast rate for a while.
function L.wake(why, extra)
    if not B.enabled() then return false end
    L.hello(why, extra)
    L.start("active")
    return true
end
