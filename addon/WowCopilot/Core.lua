-- wow-copilot bridge: shared state and small helpers.
--
-- The bridge is the in-game half of wow-copilot. A helper program outside the game writes
-- Lua into load-on-demand "slot" addons, the bridge loads them, and it answers through the
-- game's own log file. It sends no chat, takes no gameplay action and never reloads the
-- interface by itself. docs/PROTOCOL.md in the wow-copilot repository describes the format.

local ADDON, ns = ...

local B = {}
ns.B = B

B.addon = ADDON
B.version = "0.5.0"
B.protocol = 1
B.Json = WowCopilotJson

local CFG = type(WowCopilotConfig) == "table" and WowCopilotConfig or {}
local SES = type(WowCopilotSession) == "table" and WowCopilotSession or {}
B.ring = type(CFG.ring) == "number" and CFG.ring or 0
B.install = type(CFG.install) == "string" and CFG.install or "00000000"
-- How much the bridge may write to the game's log in one interface session, in megabytes.
B.budgetMB = type(CFG.budgetMB) == "number" and CFG.budgetMB > 0 and CFG.budgetMB or 200
B.helper = {
    server = type(SES.server) == "string" and SES.server or "",
    wall = type(SES.wall) == "number" and SES.wall or 0,
    expectBoot = SES.expectBoot,
}
B.loadedAt = GetTime()

-- What other addons may call. Everything else stays private to these files.
WowCopilot = { version = B.version }

---------------------------------------------------------------------------
-- Helpers

function B.now()
    return debugprofilestop()
end

function B.inCombat()
    return InCombatLockdown() and true or false
end

function B.isSecret(v)
    if type(issecretvalue) ~= "function" then return false end
    local ok, secret = pcall(issecretvalue, v)
    return ok and secret == true
end

-- A string that is safe to send: bounded, and never a secret value.
function B.text(v, limit)
    if B.isSecret(v) then return "<secret>" end
    local s = type(v) == "string" and v or tostring(v)
    limit = limit or 2000
    if #s > limit then return s:sub(1, limit) .. "...(" .. #s .. " bytes)" end
    return s
end

-- An id for this interface session: 8 hex digits, different after every login and reload.
local function newSessionId()
    local a = (time() + math.floor(GetTime() * 1000)) % 65536
    local b = math.random(0, 65535)
    return string.format("%04x%04x", a, b)
end
B.session = newSessionId()

---------------------------------------------------------------------------
-- Events

local frame = CreateFrame("Frame")
local handlers = {}

function B.on(event, fn)
    if not handlers[event] then
        handlers[event] = {}
        frame:RegisterEvent(event)
    end
    table.insert(handlers[event], fn)
end

frame:SetScript("OnEvent", function(_, event, ...)
    local list = handlers[event]
    if not list then return end
    for i = 1, #list do list[i](...) end
end)

-- Runs fn after `seconds`. An error inside goes to the normal error handler.
function B.after(seconds, fn)
    C_Timer.After(seconds, fn)
end

---------------------------------------------------------------------------
-- Saved data

local function initDB()
    if type(WowCopilotDB) ~= "table" then WowCopilotDB = {} end
    local db = WowCopilotDB
    db.v = 1
    if db.enabled == nil then db.enabled = true end
    if type(db.errors) ~= "table" then db.errors = {} end
    if type(db.stats) ~= "table" then db.stats = {} end
    -- How many interface sessions this saved data has been through. More than one means it
    -- was written at the end of a session and read back at the start of the next.
    db.sessions = (tonumber(db.sessions) or 0) + 1
    -- The session before this one, as it wrote itself down when it ended (Errors.lua). After a
    -- reload the helper asked for, the helper knows which session that was, and so can tell
    -- whether saved data really came back.
    local last = type(db.lastSession) == "table" and db.lastSession.session or nil
    B.previousSession = type(last) == "string" and last or nil
    B.db = db
end

B.on("ADDON_LOADED", function(name)
    if name == ADDON then initDB() end
end)

function B.enabled()
    return B.db ~= nil and B.db.enabled ~= false
end

-- Adds to a counter that is kept across sessions (the open questions from Phase 0).
function B.count(name, by)
    if not B.db then return end
    if type(B.db.stats) ~= "table" then B.db.stats = {} end
    B.db.stats[name] = (tonumber(B.db.stats[name]) or 0) + (by or 1)
end

function B.say(text)
    print("|cff66ccffwow-copilot|r: " .. text)
end
