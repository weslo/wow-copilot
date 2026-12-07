-- A stand-in for the WoW: Forever client, enough to run the bridge addon and a workspace
-- addon offline. tests/e2e/sim.py loads this into a fresh Lua 5.1 state for every interface
-- session and supplies __py, a table of functions that touch the fake game folder on disk.
--
-- Where Phase 0 measured the real client (docs/CAPABILITIES-forever-71309.md), this follows
-- the measurement: the log buffer reaches the disk at 48 KiB, lines are cut at 4,089 bytes,
-- a load-on-demand file is read when LoadAddOn is called, a file that did not exist when the
-- session began cannot be loaded, and a reload needs a click.
local py = __py
local mock = { clock = 0, timers = {}, frames = {}, loaded = {}, errors = {}, combat = false, fps = 60 }
__mock = mock

local handler = function(message)
    mock.errors[#mock.errors + 1] = tostring(message)
end

local function guarded(fn, ...)
    local results = { pcall(fn, ...) }
    if not results[1] then handler(results[2]) end
    return unpack(results, 2)
end

---------------------------------------------------------------------------
-- Plain globals

function debugprofilestop() return mock.clock * 1000 end
function GetTime() return mock.clock end
function time() return math.floor(py.epoch() + mock.clock) end
function date(format) return os.date(format) end
function seterrorhandler(fn) handler = fn end
function geterrorhandler() return handler end
function debugstack(start)
    -- One line per level, like the client: the caller first.
    local lines = {}
    local level = (start or 1) + 1
    while #lines < 12 do
        local info = debug.getinfo(level, "Sl")
        if not info then break end
        if info.what == "C" then
            lines[#lines + 1] = "[C]: ?"
        else
            lines[#lines + 1] = string.format("[%s]:%d: in function", info.source:gsub("^@", ""), info.currentline or 0)
        end
        level = level + 1
    end
    return table.concat(lines, "\n") .. "\n"
end
function debuglocals() return "mockLocal = 1\n" end
function print(...)
    local parts = {}
    for i = 1, select("#", ...) do parts[i] = tostring((select(i, ...))) end
    py.print(table.concat(parts, " "))
end
function GetBuildInfo() return "1.60.1", "99999", "Dec 1 2026", 16001 end
function GetLocale() return "enUS" end
function InCombatLockdown() return mock.combat end
function GetFramerate() return mock.fps end
function hooksecurefunc(target, name, fn)
    if type(target) == "string" then target, name, fn = _G, target, name end
    local original = target[name]
    target[name] = function(...)
        local results = { original(...) }
        fn(...)
        return unpack(results)
    end
end
SlashCmdList = {}

local cvars = { maxFPSBk = "30", useMaxFPSBk = "1", scriptErrors = "0" }
function GetCVar(name) return cvars[name] end
C_CVar = { GetCVar = GetCVar }

C_Log = {
    LogMessage = function(text) py.log("N", text) end,
}

---------------------------------------------------------------------------
-- Timers

C_Timer = {}
function C_Timer.After(seconds, fn)
    mock.timers[#mock.timers + 1] = { at = mock.clock + seconds, fn = fn }
end
function C_Timer.NewTicker(seconds, fn)
    local ticker = { cancelled = false }
    function ticker:Cancel() self.cancelled = true end
    local function fire()
        if ticker.cancelled then return end
        fn(ticker)
        if not ticker.cancelled then C_Timer.After(seconds, fire) end
    end
    C_Timer.After(seconds, fire)
    return ticker
end

---------------------------------------------------------------------------
-- Frames: every method exists; the ones the tests read back behave sensibly.

local methods = {}
local frameMeta = { __index = function(_, key) return methods[key] or function() end end }

local function newFrame(kind, name)
    local frame = setmetatable({ kind = kind, name = name, shown = true, events = {}, scripts = {} }, frameMeta)
    mock.frames[#mock.frames + 1] = frame
    if type(name) == "string" then _G[name] = frame end
    return frame
end

function methods:Show() self.shown = true end
function methods:Hide() self.shown = false end
function methods:IsShown() return self.shown end
function methods:RegisterEvent(event) self.events[event] = true return true end
function methods:UnregisterEvent(event) self.events[event] = nil end
function methods:UnregisterAllEvents() self.events = {} end
function methods:SetScript(name, fn) self.scripts[name] = fn end
function methods:GetScript(name) return self.scripts[name] end
function methods:SetText(text) self.text = text end
function methods:GetText() return self.text end
function methods:CreateTexture() return newFrame("Texture") end
function methods:CreateFontString()
    local region = newFrame("FontString")
    self.lastFontString = region
    return region
end

function CreateFrame(kind, name) return newFrame(kind, name) end
UIParent = newFrame("Frame", "UIParent")
Minimap = newFrame("Frame", "Minimap")

function mock.fire(event, ...)
    -- A copy, because handlers create frames.
    local frames = {}
    for i, frame in ipairs(mock.frames) do frames[i] = frame end
    for _, frame in ipairs(frames) do
        if frame.events[event] and frame.scripts.OnEvent then guarded(frame.scripts.OnEvent, frame, event, ...) end
    end
end

---------------------------------------------------------------------------
-- Addons

local function runFiles(name, files)
    local namespace = {}
    for i = 1, #files do
        local file = files[i]
        if file.code == nil then
            py.log("E", "Error loading " .. file.chunk)
        elseif file.code == "" then
            py.log("E", "File " .. file.chunk .. " is empty.")
        else
            local fn, err = loadstring(file.code, "@" .. file.chunk)
            if not fn then handler(err) else guarded(fn, name, namespace) end
        end
    end
end

function mock.loadAddon(name)
    if mock.loaded[name] then return true end
    local files, reason = py.addon_files(name)
    if not files then return false, reason end
    mock.loaded[name] = true
    runFiles(name, files)
    mock.fire("ADDON_LOADED", name)
    return true
end

C_AddOns = {
    LoadAddOn = function(name) return mock.loadAddon(name) end,
    GetNumAddOns = function() return py.addon_count() end,
}

---------------------------------------------------------------------------
-- Reload: refused unless a click is in progress

C_UI = {
    Reload = function()
        if mock.hardware then
            mock.reloadRequested = true
        else
            mock.fire("ADDON_ACTION_BLOCKED", "WowCopilot", "Reload()")
        end
    end,
}
ReloadUI = C_UI.Reload

---------------------------------------------------------------------------
-- Driving the session from Python

function mock.advance(seconds)
    mock.clock = mock.clock + seconds
    local due, rest = {}, {}
    for _, timer in ipairs(mock.timers) do
        if timer.at <= mock.clock then due[#due + 1] = timer else rest[#rest + 1] = timer end
    end
    mock.timers = rest
    table.sort(due, function(a, b) return a.at < b.at end)
    for _, timer in ipairs(due) do guarded(timer.fn) end
end

function mock.click(button)
    mock.hardware = true
    if button.scripts.OnClick then guarded(button.scripts.OnClick, button) end
    mock.hardware = false
end

function mock.slash(text)
    local command, rest = text:match("^(/%S+)%s*(.*)$")
    for key, fn in pairs(SlashCmdList) do
        local i = 1
        while _G["SLASH_" .. key .. i] do
            if _G["SLASH_" .. key .. i] == command then
                guarded(fn, rest)
                return true
            end
            i = i + 1
        end
    end
    return false
end

function mock.setCombat(on)
    if mock.combat == on then return end
    mock.combat = on
    mock.fire(on and "PLAYER_REGEN_DISABLED" or "PLAYER_REGEN_ENABLED")
end

-- Writes a value the way the client writes SavedVariables.
local function quote(text)
    return '"' .. text:gsub('[\\"\n\r]', { ["\\"] = "\\\\", ['"'] = '\\"', ["\n"] = "\\n", ["\r"] = "\\r" }) .. '"'
end

local function write(value, indent, out)
    local kind = type(value)
    if kind == "table" then
        out[#out + 1] = "{\n"
        local n = #value
        for i = 1, n do
            out[#out + 1] = indent .. "\t"
            write(value[i], indent .. "\t", out)
            out[#out + 1] = ", -- [" .. i .. "]\n"
        end
        for key, item in pairs(value) do
            if not (type(key) == "number" and key >= 1 and key <= n and key == math.floor(key)) then
                out[#out + 1] = indent .. "\t[" .. (type(key) == "string" and quote(key) or tostring(key)) .. "] = "
                write(item, indent .. "\t", out)
                out[#out + 1] = ",\n"
            end
        end
        out[#out + 1] = indent .. "}"
    elseif kind == "string" then
        out[#out + 1] = quote(value)
    elseif kind == "number" then
        out[#out + 1] = string.format("%.17g", value)
    else
        out[#out + 1] = tostring(value)
    end
end

function mock.serialize(name)
    if _G[name] == nil then return nil end
    local out = { "\n", name, " = " }
    write(_G[name], "", out)
    out[#out + 1] = "\n"
    return table.concat(out)
end
