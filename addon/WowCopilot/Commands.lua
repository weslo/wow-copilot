-- wow-copilot bridge: what the helper can ask for.
--
--   ping     are you there
--   status   what the bridge knows about itself and the client
--   errors   Lua errors, warnings and blocked actions since an id
--   eval     run a piece of Lua and describe what it returned
--   reload   show the player a button that reloads the interface
--
-- During combat an eval waits until combat ends: the bridge carries nothing about a fight
-- out of the game while the fight is on. Errors and acknowledgements still go out.

local _, ns = ...
local B = ns.B
local L = B.link

local C = { deferred = {} }
B.commands = C

---------------------------------------------------------------------------
-- Describing Lua values as text

local function quote(s)
    return (string.format("%q", s):gsub("\\\n", "\\n"))
end

local function frameLabel(v)
    if type(rawget(v, 0)) ~= "userdata" or type(v.GetObjectType) ~= "function" then return nil end
    local okType, kind = pcall(v.GetObjectType, v)
    if not okType or type(kind) ~= "string" then return nil end
    local okName, name = pcall(v.GetDebugName or v.GetName, v)
    if okName and type(name) == "string" and name ~= "" and not B.isSecret(name) then
        return "<" .. kind .. " " .. quote(name) .. ">"
    end
    return "<" .. kind .. ">"
end

local function isIdentifier(k)
    return type(k) == "string" and k:match("^[%a_][%w_]*$") ~= nil
end

local describe

local function describeTable(t, depth, seen, budget)
    local label = frameLabel(t)
    if label then return label end
    if seen[t] then return "<table, already shown>" end
    if depth >= 4 then return "<table>" end
    seen[t] = true
    local out, count, total = {}, 0, 0
    local n = #t
    for i = 1, n do
        if count >= 60 or budget.left <= 0 then break end
        count = count + 1
        out[count] = describe(t[i], depth + 1, seen, budget)
    end
    local keys = {}
    for k in pairs(t) do
        total = total + 1
        if not (type(k) == "number" and k >= 1 and k <= n and k == math.floor(k)) then keys[#keys + 1] = k end
    end
    table.sort(keys, function(a, b)
        if type(a) == type(b) and (type(a) == "number" or type(a) == "string") then return a < b end
        return tostring(a) < tostring(b)
    end)
    for i = 1, #keys do
        if count >= 60 or budget.left <= 0 then break end
        local k = keys[i]
        count = count + 1
        local name = isIdentifier(k) and k or ("[" .. describe(k, depth + 1, seen, budget) .. "]")
        out[count] = name .. " = " .. describe(t[k], depth + 1, seen, budget)
    end
    seen[t] = nil
    local text = "{ " .. table.concat(out, ", ")
    if total > count then text = text .. ", ...(" .. (total - count) .. " more)" end
    return text .. " }"
end

describe = function(v, depth, seen, budget)
    local text
    if B.isSecret(v) then
        text = "<secret>"
    else
        local kind = type(v)
        if kind == "nil" or kind == "boolean" then
            text = tostring(v)
        elseif kind == "number" then
            text = (v == math.floor(v) and v > -1e15 and v < 1e15) and string.format("%.0f", v) or string.format("%.14g", v)
        elseif kind == "string" then
            text = #v > 2000 and (quote(v:sub(1, 2000)) .. "...(" .. #v .. " bytes)") or quote(v)
        elseif kind == "table" then
            text = describeTable(v, depth, seen, budget)
        else
            text = "<" .. kind .. ">"
        end
    end
    budget.left = budget.left - #text
    return text
end

-- A readable, bounded description of any value.
function C.describe(v)
    return describe(v, 0, {}, { left = 60000 })
end

---------------------------------------------------------------------------
-- Commands

local function reply(cmd, data)
    data.id = cmd.id
    data.kind = cmd.kind
    L.send("reply", data)
end

local function status()
    local getCVar = (C_CVar and C_CVar.GetCVar) or GetCVar
    local addons = C_AddOns or {}
    local out = {
        bridge = B.version, install = B.install, session = B.session, enabled = B.enabled(),
        build = { n = 4, GetBuildInfo() }, locale = GetLocale(), combat = B.inCombat(),
        ring = B.ring, cursor = L.cursor, remaining = L.remaining(), state = L.state,
        uptime = math.floor(GetTime() - B.loadedAt), fps = math.floor(GetFramerate() + 0.5),
        logBytes = L.bytes, errors = { count = #B.errors.list, lastId = B.errors.lastId },
        stats = B.db and B.db.stats or nil, lastFailure = L.lastFailure,
        addons = type(addons.GetNumAddOns) == "function" and addons.GetNumAddOns() or nil,
        cvars = { maxFPSBk = getCVar("maxFPSBk"), useMaxFPSBk = getCVar("useMaxFPSBk"), scriptErrors = getCVar("scriptErrors") },
        workspaces = B.boot and B.boot.workspaces() or nil,
    }
    return out
end
C.status = status

local function runEval(cmd)
    local t0 = B.now()
    local out = { ok = false }
    local code = type(cmd.code) == "string" and cmd.code or ""
    local name = "=eval " .. tostring(cmd.id)
    -- "return <code>" first, so a bare expression gives its value.
    local fn = loadstring("return " .. code, name)
    local compileError
    if not fn then fn, compileError = loadstring(code, name) end
    if not fn then
        out.error = B.text(compileError, 1200)
        out.stage = "compile"
        return out
    end
    local prints = { n = 0 }
    local env = setmetatable({
        print = function(...)
            local parts = {}
            for i = 1, select("#", ...) do
                local v = select(i, ...)
                parts[i] = B.isSecret(v) and "<secret>" or tostring(v)
            end
            if prints.n < 100 then
                prints.n = prints.n + 1
                prints[prints.n] = B.text(table.concat(parts, " "), 1000)
            end
        end,
    }, { __index = _G, __newindex = _G })
    setfenv(fn, env)
    local stack
    local function gather(ok, ...)
        if not ok then
            out.error = B.text((...), 1200)
            out.stack = stack
            out.stage = "run"
            return
        end
        out.ok = true
        local results = { n = select("#", ...) }
        for i = 1, results.n do results[i] = C.describe((select(i, ...))) end
        out.results = results
    end
    gather(xpcall(fn, function(message)
        local okStack, text = pcall(debugstack, 2, 12, 4)
        stack = okStack and B.text(text, 3000) or nil
        return message
    end))
    out.prints = prints.n > 0 and prints or nil
    out.ms = math.floor((B.now() - t0) * 100 + 0.5) / 100
    return out
end

local handlers = {}

function handlers.ping()
    return { ok = true, pong = true, combat = B.inCombat(), remaining = L.remaining() }
end

function handlers.status()
    return { ok = true, status = status() }
end

function handlers.errors(cmd)
    local list = B.errors.since(cmd.since, cmd.limit)
    return { ok = true, errors = list, lastId = B.errors.lastId, dropped = B.errors.dropped }
end

function handlers.eval(cmd)
    return runEval(cmd)
end

function handlers.reload(cmd)
    B.ui.showReload(type(cmd.reason) == "string" and cmd.reason or nil)
    return { ok = true, shown = true, combat = B.inCombat() }
end

local function execute(cmd)
    local handler = handlers[cmd.kind]
    if not handler then
        reply(cmd, { ok = false, error = "unknown command: " .. B.text(cmd.kind, 40), stage = "bridge" })
        return
    end
    local ok, data = pcall(handler, cmd)
    if not ok then data = { ok = false, error = "bridge error: " .. B.text(data, 600), stage = "bridge" } end
    reply(cmd, data)
end

function C.run(cmd)
    if cmd.kind == "eval" and B.inCombat() then
        C.deferred[#C.deferred + 1] = cmd
        L.send("note", { deferred = cmd.id, why = "combat" })
        return
    end
    execute(cmd)
end

B.on("PLAYER_REGEN_ENABLED", function()
    local waiting = C.deferred
    C.deferred = {}
    for i = 1, #waiting do execute(waiting[i]) end
end)
