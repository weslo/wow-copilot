-- {{TITLE}}: the module runtime.
--
-- Every feature of this addon is a module: one file in modules/ that asks the runtime for a
-- module object and gives it an OnEnable function. The runtime remembers what a module
-- creates through it (frames, events, timers, hooks) and takes all of it down when the
-- module is switched off or replaced, so modules need no clean-up code of their own.
--
--     local ADDON, ns = ...
--     local M = ns.NewModule("Clock")
--
--     function M:OnEnable()
--         local frame = self:Frame("Frame", nil, UIParent)
--         ...
--         self:Every(1, function() ... end)
--     end
--
-- This file is part of the addon. It works without wow-copilot installed.

local ADDON, ns = ...

local Runtime = { modules = {}, order = {}, started = false, version = "4" }
ns.Runtime = Runtime

local Module = {}
Module.__index = Module

local PREFIX = "Interface/AddOns/" .. ADDON .. "/"

-- "modules\Clock.lua" and "Modules/clock.lua" name the same file.
local function fileKey(file)
    return type(file) == "string" and file:gsub("\\", "/"):lower() or nil
end

-- The file of this addon that is running right now, such as "modules/Clock.lua".
local function declaringFile()
    if Runtime.loading then return Runtime.loading end
    -- Whoever called ns.NewModule is the main chunk of a module file: the first file of this
    -- addon on the stack that is not the runtime itself.
    local ok, stack = pcall(debugstack, 2, 8, 0)
    if not ok or type(stack) ~= "string" then return nil end
    for line in stack:gmatch("[^\n]+") do
        local path = line:match("%[([^%]]+)%]") or line:match("^([^:]+):")
        if path then
            path = path:gsub("\\", "/")
            local at = path:lower():find(PREFIX:lower(), 1, true)
            -- The name ends where the client's own punctuation begins, whichever form it uses:
            -- [path]:line, path:line or [string "@path"]:line.
            local file = at and path:sub(at + #PREFIX):match('^[^"%]:]+') or nil
            if file and file:lower() ~= "runtime.lua" then return file end
        end
    end
    return nil
end

-- Hands an error to the game's error handler, which records where it happened.
local function report(err)
    local handler = geterrorhandler()
    if type(handler) == "function" then handler(err) end
    return err
end

local function call(module, method)
    local fn = module[method]
    if type(fn) ~= "function" then return true end
    return xpcall(function() return fn(module) end, function(err)
        module.error = tostring(err)
        return report(err)
    end)
end

---------------------------------------------------------------------------
-- What a module can ask for. Everything made through these is removed on disable.

-- Frames this addon made through its modules. Weak, so it holds nothing alive.
local ours = setmetatable({}, { __mode = "k" })

-- CreateFrame, tracked. The frame is hidden and silenced when the module is switched off.
function Module:Frame(kind, name, parent, template)
    local frame = CreateFrame(kind or "Frame", name, parent or UIParent, template)
    self._frames[#self._frames + 1] = frame
    ours[frame] = true
    if type(name) == "string" then
        -- The game leaves a global name on the first frame that took it. When that frame is
        -- an earlier one of ours (the module was switched off and on, or replaced), the name
        -- moves to the new frame. A name that belongs to anything else is left alone.
        local holder = _G[name]
        if holder ~= frame and (holder == nil or ours[holder]) then _G[name] = frame end
    end
    return frame
end

-- Calls handler(module, event, ...) when the game fires the event.
function Module:On(event, handler)
    if not self._events then
        self._events = CreateFrame("Frame")
        self._events:SetScript("OnEvent", function(_, fired, ...)
            local fn = self._handlers[fired]
            if fn and self.enabled then fn(self, fired, ...) end
        end)
    end
    self._handlers[event] = handler
    self._events:RegisterEvent(event)
end

function Module:Off(event)
    self._handlers[event] = nil
    if self._events then self._events:UnregisterEvent(event) end
end

-- Calls fn(module) every `seconds` until the module is switched off.
function Module:Every(seconds, fn)
    local ticker = C_Timer.NewTicker(seconds, function()
        if self.enabled then fn(self) end
    end)
    self._tickers[#self._tickers + 1] = ticker
    return ticker
end

-- Calls fn(module) once, after `seconds`, unless the module was switched off in between.
function Module:After(seconds, fn)
    local generation = self._generation
    C_Timer.After(seconds, function()
        if self.enabled and self._generation == generation then fn(self) end
    end)
end

-- hooksecurefunc that goes quiet when the module is switched off (a hook cannot be removed).
--   self:Hook("GlobalFunction", fn)   or   self:Hook(SomeTable, "Method", fn)
function Module:Hook(target, name, fn)
    if type(target) == "string" then target, name, fn = _G, target, name end
    local generation = self._generation
    hooksecurefunc(target, name, function(...)
        if self.enabled and self._generation == generation then return fn(...) end
    end)
end

function Module:Print(...)
    print("|cff66ccff{{TITLE}}|r " .. self.name .. ":", ...)
end

local function teardown(module)
    module._generation = module._generation + 1
    for i = 1, #module._tickers do module._tickers[i]:Cancel() end
    module._tickers = {}
    module._handlers = {}
    if module._events then module._events:UnregisterAllEvents() end
    for i = 1, #module._frames do
        local frame = module._frames[i]
        frame:Hide()
        pcall(frame.UnregisterAllEvents, frame)
        pcall(frame.SetScript, frame, "OnUpdate", nil)
        pcall(frame.SetScript, frame, "OnEvent", nil)
    end
    module._frames = {}
end

---------------------------------------------------------------------------
-- The registry

local function savedFor(name)
    ns.db.modules[name] = ns.db.modules[name] or {}
    return ns.db.modules[name]
end

function Runtime.Enable(name, remember)
    local module = Runtime.modules[name]
    if not module then return false, "no module called " .. tostring(name) end
    if remember and ns.db then ns.db.disabled[name] = nil end
    if module.enabled then return true end
    module.error = nil
    module.enabled = true
    if not call(module, "OnEnable") then
        module.enabled = false
        teardown(module)
        module.state = "failed"
        return false, module.error
    end
    module.state = "enabled"
    return true
end

function Runtime.Disable(name, remember)
    local module = Runtime.modules[name]
    if not module then return false, "no module called " .. tostring(name) end
    if remember and ns.db then ns.db.disabled[name] = true end
    if module.enabled then
        call(module, "OnDisable")
        module.enabled = false
        teardown(module)
    end
    module.state = "disabled"
    return true
end

-- Declares a module. Loading the same file again replaces the earlier version.
function ns.NewModule(name)
    assert(type(name) == "string" and name ~= "", "a module needs a name")
    local old = Runtime.modules[name]
    if old then
        if old.enabled then
            call(old, "OnDisable")
            old.enabled = false
            teardown(old)
        end
    else
        Runtime.order[#Runtime.order + 1] = name
    end
    local module = setmetatable({
        name = name, enabled = false, state = "new", file = declaringFile(),
        _frames = {}, _tickers = {}, _handlers = {}, _generation = 0,
    }, Module)
    Runtime.modules[name] = module
    if ns.db then module.db = savedFor(name) end
    if Runtime.declared then
        -- Runtime.Load is running this file and starts the module when the file has finished.
        Runtime.declared[#Runtime.declared + 1] = name
    elseif Runtime.started then
        -- Declared after login by other means. Start it once its file has run.
        C_Timer.After(0, function()
            if Runtime.modules[name] == module and not ns.db.disabled[name] then Runtime.Enable(name) end
        end)
    end
    return module
end

-- Switches a module off and forgets it.
function Runtime.Remove(name)
    if not Runtime.modules[name] then return false end
    Runtime.Disable(name)
    Runtime.modules[name] = nil
    for i, known in ipairs(Runtime.order) do
        if known == name then
            table.remove(Runtime.order, i)
            break
        end
    end
    return true
end

function Runtime.List()
    local list = {}
    for i, name in ipairs(Runtime.order) do
        local module = Runtime.modules[name]
        list[i] = { name = name, enabled = module.enabled, state = module.state, error = module.error, file = module.file }
    end
    return list
end

-- Runs Lua as if it were the named file of this addon, and starts the modules it declares.
-- wow-copilot uses this to replace a module in the running game without a reload; errors
-- then name the right file and line. Returns: did the file run, the error if not, and the
-- names of the modules it declared.
function Runtime.Load(file, code)
    file = file:gsub("\\", "/")
    local chunk, problem = loadstring(code, "@" .. PREFIX .. file)
    if not chunk then return false, problem, {} end
    local before = {}
    for _, name in ipairs(Runtime.order) do
        if fileKey(Runtime.modules[name].file) == fileKey(file) then before[name] = true end
    end
    local declared, message = {}, nil
    Runtime.loading, Runtime.declared = file, declared
    local ok = xpcall(function() chunk(ADDON, ns) end, function(err)
        message = tostring(err)
        return report(err)
    end)
    Runtime.loading, Runtime.declared = nil, nil
    for _, name in ipairs(declared) do
        before[name] = nil
        if Runtime.started and not (ns.db and ns.db.disabled[name]) then Runtime.Enable(name) end
    end
    -- A module this file used to declare and no longer does is gone.
    for name in pairs(before) do Runtime.Remove(name) end
    return ok, message, declared
end

-- Removes every module whose file is not in the list. `files` names the module files that
-- exist, such as { "modules/Clock.lua" }. Returns the names of the modules removed.
function Runtime.Prune(files)
    local present = {}
    for _, file in ipairs(files) do present[fileKey(file)] = true end
    local gone = {}
    for _, name in ipairs(Runtime.order) do
        local key = fileKey(Runtime.modules[name].file)
        if key and key:find("^modules/") and not present[key] then gone[#gone + 1] = name end
    end
    for _, name in ipairs(gone) do Runtime.Remove(name) end
    return gone
end

---------------------------------------------------------------------------
-- Start-up

local loader = CreateFrame("Frame")
loader:RegisterEvent("ADDON_LOADED")
loader:RegisterEvent("PLAYER_LOGIN")
loader:SetScript("OnEvent", function(_, event, name)
    if event == "ADDON_LOADED" and name == ADDON then
        if type({{DB}}) ~= "table" then {{DB}} = {} end
        ns.db = {{DB}}
        ns.db.modules = type(ns.db.modules) == "table" and ns.db.modules or {}
        ns.db.disabled = type(ns.db.disabled) == "table" and ns.db.disabled or {}
        for _, moduleName in ipairs(Runtime.order) do Runtime.modules[moduleName].db = savedFor(moduleName) end
    elseif event == "PLAYER_LOGIN" then
        Runtime.started = true
        for _, moduleName in ipairs(Runtime.order) do
            if ns.db.disabled[moduleName] then
                Runtime.modules[moduleName].state = "disabled"
            else
                Runtime.Enable(moduleName)
            end
        end
    end
end)

-- /{{SLASH}} lists the modules; "/{{SLASH}} off Clock" and "/{{SLASH}} on Clock" switch one.
SLASH_{{SLASHKEY}}1 = "/{{SLASH}}"
SlashCmdList["{{SLASHKEY}}"] = function(text)
    local verb, target = (text or ""):match("^%s*(%S*)%s*(.-)%s*$")
    verb = verb:lower()
    if (verb == "on" or verb == "off") and target ~= "" then
        local ok, problem
        if verb == "on" then ok, problem = Runtime.Enable(target, true) else ok, problem = Runtime.Disable(target, true) end
        print("|cff66ccff{{TITLE}}|r: " .. (ok and (target .. " is " .. verb) or tostring(problem)))
        return
    end
    print("|cff66ccff{{TITLE}}|r modules:")
    for _, entry in ipairs(Runtime.List()) do
        print("  " .. entry.name .. ": " .. entry.state .. (entry.error and (" (" .. entry.error .. ")") or ""))
    end
    print("  /{{SLASH}} on <module> and /{{SLASH}} off <module> switch one.")
end

-- wow-copilot's bridge, when it is installed, lists these modules in its reports.
if type(WowCopilot) == "table" and type(WowCopilot.RegisterWorkspace) == "function" then
    WowCopilot.RegisterWorkspace(ADDON, {
        version = Runtime.version, ListModules = Runtime.List, Load = Runtime.Load, Prune = Runtime.Prune,
        Enable = Runtime.Enable, Disable = Runtime.Disable, Remove = Runtime.Remove,
    })
end
