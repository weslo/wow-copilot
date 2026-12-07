-- wow-copilot bridge: Lua errors, warnings and blocked actions.
--
-- The handler is installed while this file loads, so errors in every addon that loads later
-- are caught. Whatever handler was there before (the default one, or an error addon such as
-- BugSack) still gets every error.

local _, ns = ...
local B = ns.B

local E = { list = {}, bySignature = {}, lastId = 0, max = 60, dropped = 0 }
B.errors = E

local function add(kind, message, stack, locals)
    local signature = kind .. "\n" .. message
    local known = E.bySignature[signature]
    if known then
        known.count = known.count + 1
        known.last = time()
        return known
    end
    E.lastId = E.lastId + 1
    local record = {
        id = E.lastId, kind = kind, msg = message, stack = stack, locals = locals,
        count = 1, at = time(), last = time(), combat = B.inCombat(), session = B.session,
    }
    E.bySignature[signature] = record
    table.insert(E.list, record)
    if #E.list > E.max then
        local old = table.remove(E.list, 1)
        E.bySignature[old.kind .. "\n" .. old.msg] = nil
        E.dropped = E.dropped + 1
    end
    return record
end
E.add = add

-- Frames that belong to error handling itself, not to the code that failed.
local function isPlumbing(line)
    return line:find("^%[C%]") or line:find("^%[string \"=%[C%]\"%]") or line:find("WowCopilot/Errors.lua", 1, true)
        or line:find("AddOns/!", 1, true) or line:find("BugSack", 1, true)
end

local STACK_START = 2

-- Called inside the error handler. Never raises.
local function capture(message)
    local text = B.text(message, 1200)
    local okStack, stack = pcall(debugstack, STACK_START, 20, 4)
    stack = okStack and type(stack) == "string" and stack or ""

    -- Which frame failed? The message starts with "file:line:", and the frame that failed
    -- shows the same file and line. Failing that, take the first frame that is not plumbing.
    local file, lineNumber = text:match("^(.-):(%d+): ")
    local wanted = file and ("[" .. file .. "]:" .. lineNumber .. ":") or nil
    local kept, failing, firstReal = {}, nil, nil
    local level = STACK_START
    for line in stack:gmatch("[^\n]+") do
        local plumbing = isPlumbing(line)
        if #kept > 0 or not plumbing then kept[#kept + 1] = line end
        if not plumbing and not firstReal then firstReal = level end
        if wanted and not failing and line:find(wanted, 1, true) then failing = level end
        level = level + 1
    end
    local locals
    local target = failing or firstReal
    if target then
        local okLocals, found = pcall(debuglocals, target)
        if okLocals and type(found) == "string" and found ~= "" then locals = B.text(found, 1500) end
    end
    add("error", text, B.text(table.concat(kept, "\n"), 3000), locals)
end

local previous = geterrorhandler()
local busy = false

local function handler(message, ...)
    if not busy then
        busy = true
        pcall(capture, message)
        busy = false
    end
    if type(previous) == "function" then return previous(message, ...) end
end

seterrorhandler(handler)
E.handler = handler

B.on("LUA_WARNING", function(_, text)
    add("warning", B.text(text, 1200))
end)

local function blocked(kind)
    return function(addon, func)
        add(kind, B.text(addon, 100) .. " tried to call " .. B.text(func, 200))
    end
end
B.on("ADDON_ACTION_BLOCKED", blocked("blocked"))
B.on("ADDON_ACTION_FORBIDDEN", blocked("forbidden"))

-- Records after `since`, oldest first, at most `limit`.
function E.since(since, limit)
    local out = { n = 0 }
    since = type(since) == "number" and since or 0
    limit = type(limit) == "number" and limit or 20
    for i = 1, #E.list do
        local r = E.list[i]
        if r.id > since and out.n < limit then
            out.n = out.n + 1
            out[out.n] = {
                id = r.id, kind = r.kind, msg = r.msg, stack = r.stack, locals = r.locals,
                count = r.count, at = r.at, last = r.last, combat = r.combat,
            }
        end
    end
    return out
end

-- Kept in the saved file, so the helper can read the last session's errors after a reload
-- even when the live link was not in use.
B.on("PLAYER_LOGOUT", function()
    if not B.db then return end
    local keep = E.since(math.max(0, E.lastId - 30), 30)
    local saved = {}
    for i = 1, keep.n do saved[i] = keep[i] end
    B.db.errors = saved
    B.db.lastSession = { session = B.session, ended = time(), errors = E.lastId }
end)
