-- A small stand-in for the WoW client, enough to run the capability probe offline.
-- tests/probe/sim.py loads this into a fresh Lua 5.1 state for every "UI session" and
-- supplies __py, a table of functions that touch the fake game folder on disk.
--
-- It imitates what the plan expects of the client, not what the client is known to do:
-- log lines are buffered, load-on-demand files are read when LoadAddOn is called, and
-- reload calls are refused unless a button click is in progress.
local py = __py
local mock = { clock = 0, timers = {}, frames = {}, loaded = {}, errors = {} }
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
function seterrorhandler(fn) handler = fn end
function geterrorhandler() return handler end
function debugstack() return "mock stack" end
function debuglocals() return "mock locals" end
function print(...)
    local parts = {}
    for i = 1, select("#", ...) do parts[i] = tostring((select(i, ...))) end
    py.print(table.concat(parts, " "))
end
function GetBuildInfo() return "1.60.1", "99999", "Dec 1 2026", 16001 end
function GetLocale() return "enUS" end
function InCombatLockdown() return false end
function GetPhysicalScreenSize() return 1920, 1080 end
function GetScreenWidth() return 1365.33 end
function GetScreenHeight() return 768 end
function GetFramerate() return 60 end
SlashCmdList = {}

local cvars = { screenshotFormat = "jpeg", screenshotQuality = "3", Sound_EnableAllSound = "1",
    Sound_EnableSFX = "1", Sound_MasterVolume = "1", maxFPSBk = "30", scriptErrors = "0", uiScale = "1", useUiScale = "0" }
function GetCVar(name) return cvars[name] end
function SetCVar(name, value)
    cvars[name] = value ~= nil and tostring(value) or nil
    return true
end
C_CVar = { GetCVar = GetCVar, SetCVar = SetCVar }

Enum = { LogPriority = { Fatal = 1, Error = 2, Warning = 3, Normal = 10, Debug = 30, Spam = 40 } }
if not py.no_log() then
    C_Log = {
        LogMessage = function(text) py.log("N", text) end,
        LogWarningMessage = function(text) py.log("W", text) end,
        LogErrorMessage = function(text) py.log("E", text) end,
        LogMessageWithPriority = function(priority, text) py.log(tostring(priority), text) end,
    }
end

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
-- Frames: every method exists; the ones the probe reads back behave sensibly.

local methods = {}
local frameMeta = { __index = function(_, key) return methods[key] or function() end end }

local function newFrame(kind)
    local frame = setmetatable({ kind = kind, shown = true, events = {}, scripts = {} }, frameMeta)
    mock.frames[#mock.frames + 1] = frame
    return frame
end

function methods:Show() self.shown = true end
function methods:Hide() self.shown = false end
function methods:IsShown() return self.shown end
function methods:SetShown(shown) self.shown = shown and true or false end
function methods:RegisterEvent(event) self.events[event] = true return true end
function methods:UnregisterEvent(event) self.events[event] = nil end
function methods:UnregisterAllEvents() self.events = {} end
function methods:IsEventRegistered(event) return self.events[event] == true end
function methods:SetScript(name, fn) self.scripts[name] = fn end
function methods:GetScript(name) return self.scripts[name] end
function methods:SetText(text) self.text = text end
function methods:GetText() return self.text end
function methods:CreateTexture() return newFrame("Texture") end
function methods:CreateFontString() return newFrame("FontString") end
function methods:SetTexture(path) self.texture = path return true end
function methods:GetTexture() return self.texture end
function methods:IsObjectLoaded() return true end
function methods:GetSize() return 4, 4 end
function methods:GetRect() return 100, 200, 256, 128 end
function methods:GetEffectiveScale() return 1 end

function CreateFrame(kind) return newFrame(kind) end
UIParent = newFrame("Frame")
AddonList = newFrame("Frame")
AddonList.shown = false

function mock.fire(event, ...)
    for _, frame in ipairs(mock.frames) do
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
            handler("Couldn't open " .. file.chunk)
        else
            local fn, err = loadstring(file.code, "@" .. file.chunk)
            if not fn then handler(err) else guarded(fn, name, namespace) end
        end
    end
end

function mock.loadAddon(name)
    if mock.loaded[name] then return true end
    local files, reason = py.addon_files(name)
    if not files then return nil, reason end
    mock.loaded[name] = true
    runFiles(name, files)
    mock.fire("ADDON_LOADED", name)
    return true
end

C_AddOns = {
    LoadAddOn = function(name) return mock.loadAddon(name) end,
    IsAddOnLoaded = function(name)
        local loaded = mock.loaded[name] == true
        return loaded, loaded
    end,
    DoesAddOnExist = function(name) return py.addon_known(name) end,
    GetAddOnInfo = function(name)
        if not py.addon_known(name) then return name, nil, nil, false, "MISSING" end
        return name, name, "", true, nil
    end,
    GetAddOnMetadata = function(name, field) return py.addon_meta(name, field) end,
    GetNumAddOns = function() return py.addon_count() end,
}

---------------------------------------------------------------------------
-- Files, sound, screenshots, reload

function PlaySoundFile(path) if py.file_known(path) then return true, 1 end return nil end
function StopSound() end
C_UIFileAsset = {
    IsKnownFile = function(path) return py.file_known(path) end,
    IsLooseFile = function(path) return py.file_known(path) end,
}

function Screenshot()
    mock.fire("SCREENSHOT_STARTED")
    py.screenshot(cvars.screenshotFormat)
    C_Timer.After(0.1, function() mock.fire("SCREENSHOT_SUCCEEDED") end)
end

local function reload(name)
    return function()
        if mock.hardware then
            mock.reloadRequested = true
        else
            mock.fire("ADDON_ACTION_FORBIDDEN", "WowCopilotProbe", name)
        end
    end
end
C_UI = { Reload = reload("C_UI.Reload()") }
ReloadUI = reload("ReloadUI()")
UIReload = reload("UIReload()")

---------------------------------------------------------------------------
-- Driving the session from Python

function mock.advance(seconds)
    mock.clock = mock.clock + seconds
    for _, frame in ipairs(mock.frames) do
        if frame.scripts.OnUpdate then guarded(frame.scripts.OnUpdate, frame, seconds) end
    end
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
    local out = { "\n", name, " = " }
    write(_G[name], "", out)
    out[#out + 1] = "\n"
    return table.concat(out)
end
