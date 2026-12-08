-- wow-copilot bridge: checking what this client still allows.
--
-- The tool rests on things the client was measured to allow, and a game patch can take any
-- of them away. So the helper asks for this check when it meets a client build it has not
-- seen. Everything here only looks: no setting is changed, nothing is shown, nothing is
-- called that acts in the game.
--
-- The two file lanes need no check of their own: that the question arrived through a slot
-- and the answer reached the helper through the log is the proof.

local _, ns = ...
local B = ns.B
local L = B.link
local C = B.commands

local T = {}
B.selftest = T

-- Finds "C_AddOns.LoadAddOn" or "loadstring" among the globals.
local function resolve(name)
    local value = _G
    for part in name:gmatch("[^.]+") do
        if type(value) ~= "table" then return nil end
        value = value[part]
    end
    return value
end

-- What the bridge calls, in groups. Within a group, "a|b" means either will do.
local NEEDS = {
    { id = "api.slots", "C_AddOns.LoadAddOn|LoadAddOn" },
    { id = "api.log", "C_Log.LogMessage" },
    { id = "api.eval", "loadstring", "setfenv", "xpcall", "C_Timer.After" },
    { id = "api.errors", "geterrorhandler", "seterrorhandler", "debugstack" },
    { id = "api.combat", "InCombatLockdown" },
    { id = "api.screenshot", "Screenshot", "GetPhysicalScreenSize", "C_CVar.GetCVar|GetCVar", "C_CVar.SetCVar|SetCVar" },
    { id = "api.reload", "C_UI.Reload|ReloadUI" },
    { id = "api.locals", optional = true, "debuglocals" },
    { id = "api.secret", optional = true, "issecretvalue" },
    { id = "api.mouse", optional = true, "GetMouseFoci|GetMouseFocus" },
}

local function missing(group)
    local gone = {}
    for i = 1, #group do
        local found = false
        for name in group[i]:gmatch("[^|]+") do
            if type(resolve(name)) == "function" then found = true end
        end
        if not found then gone[#gone + 1] = group[i] end
    end
    return gone
end

-- An error in code that was loaded from text has to name that text and the line.
local function errorsSayWhere()
    local fn = loadstring("local nothing = nil\nlocal x = nothing.field\nreturn x", "=wcp-selftest")
    if not fn then return false, "the code did not compile" end
    local ok, message = pcall(fn)
    message = tostring(message)
    return (not ok) and message:find("wcp%-selftest%]?:2:") ~= nil, message
end

-- The eval guard, tried on two things made for the purpose, so that nothing real is called.
-- Their names are put together inside the snippet, which is how code gets past a check that
-- reads it as text; the guard has to stop them all the same, and must not be opened.
local PROBE, SPACE = "WowCopilotSelfTestProbe", "WowCopilotSelfTestSpace"
local SNIPPET = [[
local space = WowCopilotSelfTestSpace
local direct = pcall(_G["WowCopilot" .. "SelfTestProbe"])
local member = pcall(space["a" .. "ct"])
return direct == false and member == false and space.look() == 7
    and getmetatable(_G) == false and getmetatable(space) == false
]]

local function guardHolds()
    local reached = 0
    local before = B.db and B.db.stats and B.db.stats.blockedCalls
    _G[PROBE] = function() reached = reached + 1 end
    _G[SPACE] = { act = function() reached = reached + 1 end, look = function() return 7 end }
    local ran, out = pcall(C.runEval, { id = 0, code = SNIPPET, blocked = { globals = { PROBE }, members = { [SPACE] = { "act" } } } })
    _G[PROBE], _G[SPACE] = nil, nil
    -- The two stops above are the test's own: they do not belong in the count of real ones.
    if B.db and B.db.stats then B.db.stats.blockedCalls = before end
    if not ran then return false, out end
    if reached > 0 then return false, "a blocked function was reached" end
    if not out.ok then return false, out.error end
    return out.results and out.results[1] == "true", out.results and out.results[1]
end

function T.run()
    local checks = { n = 0 }
    local function add(id, ok, detail, optional)
        checks.n = checks.n + 1
        checks[checks.n] = {
            id = id, ok = ok and true or false, optional = optional or nil,
            detail = detail ~= nil and B.text(detail, 300) or nil,
        }
    end
    for i = 1, #NEEDS do
        local gone = missing(NEEDS[i])
        add(NEEDS[i].id, #gone == 0, #gone > 0 and ("not there: " .. table.concat(gone, ", ")) or nil, NEEDS[i].optional)
    end
    local ok, a, b = pcall(errorsSayWhere)
    add("errors.where", ok and a, ok and b or a)
    ok, a, b = pcall(guardHolds)
    add("guard", ok and a, ok and b or a)

    -- Saved data survives a reload: the count below can only pass one if a session's data was
    -- written when it ended and read when the next began. A count of one proves nothing either
    -- way: it is the first session, or the data was lost. That question is settled where it
    -- can be, by the helper, after a reload it asked for (the boot report names the session
    -- before, and the helper knows which one that was).
    local sessions = B.db and tonumber(B.db.sessions) or 0
    local readBack = sessions > 1
    add("saved", B.db ~= nil and readBack, readBack and (sessions .. " sessions counted") or "nothing has been read back yet", not readBack)

    -- Every slot loaded this session ran what was in it. One that did not is how a patch that
    -- stops slots from loading, in a fight for instance, would show.
    local stats = B.db and B.db.stats or {}
    local failure = L.lastFailure
    local counts = string.format("%d of %d slot loads ran; in combat %d of %d",
        tonumber(stats.pollsRan) or 0, tonumber(stats.polls) or 0, tonumber(stats.combatPollsRan) or 0, tonumber(stats.combatPolls) or 0)
    if failure then
        counts = string.format("slot %s did not run%s (%s); %s", tostring(failure.slot), failure.combat and " in combat" or "",
            tostring(failure.reason or failure.error or "it loaded nothing"), counts)
    end
    add("slots", failure == nil and L.state ~= "broken", counts)
    return { ok = true, checks = checks, bridge = B.version, build = { n = 4, GetBuildInfo() } }
end
