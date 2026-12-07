-- wow-copilot capability probe (Phase 0).
--
-- A temporary addon. It measures what the WoW: Forever client lets an addon and an
-- outside helper program (probe/harness/probe.mjs) do through ordinary files:
--   in:   load-on-demand "slot" addons whose Lua file the helper rewrites
--   out:  C_Log.LogMessage -> Logs\General.log, SavedVariables, Screenshot()
-- It sends no chat, takes no gameplay action and reads nothing about other players.
-- Tests are numbered E1..E10 as in FEASIBILITY-AND-BUILDOUT-PLAN.md.

local ADDON_NAME = ...

local Json = WowCopilotProbeJson
local CFG = WowCopilotProbeConfig or {}
local RUN = type(CFG.run) == "string" and CFG.run or "00000000"
local RING = type(CFG.slots) == "number" and CFG.slots or 0
local SIG = "Interface\\AddOns\\WowCopilotProbe\\sig\\"

-- Slot numbers; probe/harness/layout.mjs holds the same table.
local SLOT = {
    handshake = { 1, 23, 33 }, handshakeSize = 10, -- first slot of each handshake attempt
    fresh = 11, untouched = 12, empty = 13, missing = 14, syntax = 15, runtime = 16,
    ticking = 17, big256k = 18, big2m = 19, module = 20, bomcrlf = 21,
    soakFirst = 43, soakLast = 52, combat = 53,
    late = 9001,
}

local P = { version = "0.1.0", session = 0, stage = "A", seq = 0, inbox = {}, handshake = {} }
WowCopilotProbe = P
local DB

---------------------------------------------------------------------------
-- Small helpers

local function now()
    return debugprofilestop()
end

local function isSecret(v)
    if type(issecretvalue) ~= "function" then return false end
    local ok, secret = pcall(issecretvalue, v)
    return ok and secret == true
end

-- Makes a value safe to report: no secrets, no functions or frames, no huge strings.
local function safe(v, limit)
    if isSecret(v) then return "<secret>" end
    local kind = type(v)
    if v == nil or kind == "boolean" or kind == "number" then return v end
    if kind == "string" then
        limit = limit or 2000
        if #v > limit then return v:sub(1, limit) .. "...(" .. #v .. " bytes)" end
        return v
    end
    return "<" .. kind .. ">"
end

-- Calls fn in protected mode. Returns { ok = true, v = { n = count, ... } } or { ok = false, err = text }.
local function try(fn, ...)
    if type(fn) ~= "function" then return { ok = false, err = "missing function" } end
    local function gather(ok, ...)
        if not ok then return { ok = false, err = safe(tostring((...))) } end
        local out = { n = select("#", ...) }
        for i = 1, out.n do out[i] = safe((select(i, ...))) end
        return { ok = true, v = out }
    end
    return gather(pcall(fn, ...))
end

local function first(result)
    if type(result) == "table" and result.ok and type(result.v) == "table" then return result.v[1] end
    return nil
end

-- Adler-32 as 8 hex digits. The helper program computes the same value.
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
local function tohex(s)
    return (s:gsub(".", HEX))
end

local function copyEnum(t)
    if type(t) ~= "table" then return nil end
    local out = {}
    for k, v in pairs(t) do
        if type(k) == "string" and (type(v) == "number" or type(v) == "string") then out[k] = v end
    end
    return out
end

-- Shortens long strings inside a table before it is reported.
local function summarize(data)
    if type(data) ~= "table" then return safe(data, 300) end
    local out = {}
    for k, v in pairs(data) do
        if type(v) == "string" and #v > 300 then
            out[k] = { len = #v, head = v:sub(1, 40) }
        elseif type(v) == "table" then
            out[k] = "<table>"
        else
            out[k] = safe(v, 300)
        end
    end
    return out
end

local function note(text)
    if not DB then return end
    DB.notes = DB.notes or {}
    if #DB.notes < 60 then DB.notes[#DB.notes + 1] = { ms = now(), text = safe(tostring(text), 400) } end
end

local function after(seconds, fn)
    C_Timer.After(seconds, function()
        local ok, err = pcall(fn)
        if not ok then note("timer error: " .. tostring(err)) end
    end)
end

-- Runs the functions in order with a pause between them, then onEnd.
local function chain(fns, gap, onEnd)
    local i = 0
    local function step()
        i = i + 1
        local fn = fns[i]
        if not fn then
            if onEnd then onEnd() end
            return
        end
        local ok, err = pcall(fn)
        if not ok then note("chain error: " .. tostring(err)) end
        after(gap, step)
    end
    step()
end

local AddOns = C_AddOns or {}
local LoadAddOnFn = AddOns.LoadAddOn or LoadAddOn
local IsLoadedFn = AddOns.IsAddOnLoaded or IsAddOnLoaded
local ExistsFn = AddOns.DoesAddOnExist
local InfoFn = AddOns.GetAddOnInfo or GetAddOnInfo
local MetaFn = AddOns.GetAddOnMetadata or GetAddOnMetadata
local NumFn = AddOns.GetNumAddOns or GetNumAddOns

local function getCVar(name)
    return first(try((C_CVar and C_CVar.GetCVar) or GetCVar, name))
end

local function setCVar(name, value)
    return try((C_CVar and C_CVar.SetCVar) or SetCVar, name, value)
end

local function inCombat()
    return InCombatLockdown() and true or false
end

---------------------------------------------------------------------------
-- Outbound lane: the game's own log file

local PAD = "WCPPAD" .. string.rep("0", 3994)
local PAD_LINES = 25

local function rawlog(line)
    local fn = C_Log and C_Log.LogMessage
    if type(fn) ~= "function" then return false, "C_Log.LogMessage is missing" end
    return pcall(fn, line)
end

-- The client holds log lines in a buffer of roughly 96 KiB. About 100,000 bytes
-- of filler push everything before them onto the disk.
local function pad()
    for _ = 1, PAD_LINES do rawlog(PAD) end
end

-- One message: JSON, hex-encoded, split over lines of at most 3,000 hex digits.
local function send(kind, data, noPad)
    P.seq = P.seq + 1
    local json = Json.encode({ t = kind, s = P.session, q = P.seq, e = time(), g = math.floor(GetTime() * 1000), d = data })
    local sum = adler32(json)
    local hex = tohex(json)
    local parts = math.max(1, math.ceil(#hex / 3000))
    for i = 1, parts do
        rawlog(string.format("WCP1 %s %d %d %d/%d %s %s", RUN, P.session, P.seq, i, parts,
            hex:sub((i - 1) * 3000 + 1, i * 3000), sum))
    end
    if not noPad then pad() end
end

function P:Report(name, data)
    local stage = P.stage
    DB.reports[stage] = DB.reports[stage] or {}
    DB.reports[stage][name] = data
    send("report", { stage = stage, name = name, data = data })
end

---------------------------------------------------------------------------
-- Inbound lane: load-on-demand slot addons

-- Every slot file calls this. The helper program decides what the arguments are.
function WowCopilotProbe_Slot(n, kind, data)
    local item = { n = n, kind = kind, data = data, at = now() }
    P.inbox[#P.inbox + 1] = item
end

local function slotName(n)
    return string.format("WowCopilotProbe_Slot_%04d", n)
end

-- Loads slot n and returns a report of what happened, plus the raw item it delivered (if any).
local function loadSlot(n)
    local name = slotName(n)
    local before = #P.inbox
    local t0 = now()
    local res = try(LoadAddOnFn, name)
    local out = { slot = n, load = res, ms = now() - t0, combat = inCombat(), loaded = try(IsLoadedFn, name) }
    local got = P.inbox[before + 1]
    out.calls = #P.inbox - before
    if got then
        out.kind = safe(got.kind)
        out.data = summarize(got.data)
        if type(got.data) == "table" and type(got.data.text) == "string" then
            out.len, out.sum = #got.data.text, adler32(got.data.text)
            out.expectLen, out.expectSum = safe(got.data.len), safe(got.data.sum)
        end
    end
    return out, got
end

---------------------------------------------------------------------------
-- Error capture (E8)

local function installErrorTap()
    if P.errorTap then return end
    local tap = { seen = {} }
    tap.prev = type(geterrorhandler) == "function" and geterrorhandler() or nil
    tap.handler = function(msg, ...)
        local rec = { msg = safe(msg, 600), ms = now() }
        local okStack, stack = pcall(debugstack, 2, 8, 8)
        rec.stack = okStack and safe(stack, 1500) or ("debugstack failed: " .. safe(tostring(stack), 200))
        local okLocals, locals = pcall(debuglocals, 2)
        rec.locals = okLocals and safe(locals, 800) or ("debuglocals failed: " .. safe(tostring(locals), 200))
        if #tap.seen < 12 then tap.seen[#tap.seen + 1] = rec end
        if type(tap.prev) == "function" then return tap.prev(msg, ...) end
    end
    tap.set = try(seterrorhandler, tap.handler)
    P.errorTap = tap
end

local function removeErrorTap()
    local tap = P.errorTap
    if not tap then return nil end
    if type(geterrorhandler) == "function" and geterrorhandler() == tap.handler and type(tap.prev) == "function" then
        tap.restored = pcall(seterrorhandler, tap.prev)
    end
    P.errorTap = nil
    return tap
end

-- Compiles code under a chosen chunk name and runs it, keeping the stack if it fails.
local function runModule(data)
    local out = { name = safe(data.name) }
    local fn, err = loadstring(data.code, "@" .. tostring(data.name))
    out.compiled, out.compileErr = fn ~= nil, safe(err, 400)
    if fn then
        local ok, msg = xpcall(fn, function(m)
            local okStack, stack = pcall(debugstack, 2, 6, 6)
            out.stack = okStack and safe(stack, 1500) or ("debugstack failed: " .. safe(tostring(stack), 200))
            local okLocals, locals = pcall(debuglocals, 2)
            out.locals = okLocals and safe(locals, 800) or ("debuglocals failed: " .. safe(tostring(locals), 200))
            return m
        end)
        out.ok, out.msg = ok, safe(msg, 400)
    end
    return out
end

---------------------------------------------------------------------------
-- Panel

local function buildPanel()
    local panel = CreateFrame("Frame", "WowCopilotProbePanel", UIParent)
    panel:SetSize(470, 170)
    panel:SetPoint("TOP", UIParent, "TOP", 0, -110)
    panel:SetFrameStrata("DIALOG")
    panel:SetMovable(true)
    panel:EnableMouse(true)
    panel:RegisterForDrag("LeftButton")
    panel:SetScript("OnDragStart", panel.StartMoving)
    panel:SetScript("OnDragStop", panel.StopMovingOrSizing)

    local bg = panel:CreateTexture(nil, "BACKGROUND")
    bg:SetAllPoints()
    bg:SetColorTexture(0.04, 0.04, 0.06, 0.92)

    local title = panel:CreateFontString(nil, "OVERLAY", "GameFontNormalLarge")
    title:SetPoint("TOP", 0, -12)
    title:SetText("wow-copilot capability probe")

    local text = panel:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
    text:SetPoint("TOPLEFT", 16, -40)
    text:SetWidth(438)
    text:SetJustifyH("LEFT")
    text:SetJustifyV("TOP")

    local progress = panel:CreateFontString(nil, "OVERLAY", "GameFontDisableSmall")
    progress:SetPoint("BOTTOMLEFT", 16, 14)

    local okButton, button = pcall(CreateFrame, "Button", nil, panel, "UIPanelButtonTemplate")
    if not okButton or not button then
        button = CreateFrame("Button", nil, panel)
        local face = button:CreateTexture(nil, "BACKGROUND")
        face:SetAllPoints()
        face:SetColorTexture(0.45, 0.1, 0.1, 1)
        local label = button:CreateFontString(nil, "OVERLAY", "GameFontNormal")
        label:SetPoint("CENTER")
        button.SetText = function(_, value) label:SetText(value) end
    end
    button:SetSize(200, 26)
    button:SetPoint("BOTTOMRIGHT", -16, 12)
    button:Hide()

    -- A solid magenta rectangle. The helper program looks for it in screenshots to
    -- check that a frame's reported position matches where it is drawn (E5).
    local swatch = CreateFrame("Frame", nil, UIParent)
    swatch:SetSize(256, 128)
    swatch:SetPoint("CENTER", UIParent, "CENTER", 0, -140)
    swatch:SetFrameStrata("TOOLTIP")
    local fill = swatch:CreateTexture(nil, "OVERLAY")
    fill:SetAllPoints()
    fill:SetColorTexture(1, 0, 1, 1)
    swatch:Hide()

    -- Almost invisible parent for the textures of the signal test (E3).
    local holder = CreateFrame("Frame", nil, UIParent)
    holder:SetSize(4, 4)
    holder:SetPoint("BOTTOMLEFT", UIParent, "BOTTOMLEFT", 2, 2)
    holder:SetAlpha(0.02)

    P.panel, P.text, P.progress, P.button, P.swatch, P.holder = panel, text, progress, button, swatch, holder
end

function P:Status(message, index, total)
    if not P.panel then return end
    P.text:SetText(message or "")
    if index and total then
        P.progress:SetText(string.format("Stage %s, test %d of %d", P.stage, index, total))
    else
        P.progress:SetText("")
    end
    P.panel:Show()
end

function P:Button(label, onClick)
    if not P.button then return end
    if not label then
        P.button:Hide()
        return
    end
    P.button:SetText(label)
    P.button:SetScript("OnClick", function()
        local ok, err = pcall(onClick)
        if not ok then note("button error: " .. tostring(err)) end
    end)
    P.button:Show()
end

---------------------------------------------------------------------------
-- Step runner

-- steps: { name, label, fn(done, acc), timeout }. A step fills acc and calls done().
function P:RunSteps(steps, onDone)
    local i = 0
    local function nextStep()
        i = i + 1
        local step = steps[i]
        if not step or P.stopped then
            if onDone and not P.stopped then onDone() end
            return
        end
        P:Status(step.label or step.name, i, #steps)
        local acc, finished = {}, false
        local function done()
            if finished then return end
            finished = true
            P:Report(step.name, acc)
            after(0.3, nextStep)
        end
        local t0 = now()
        local ok, err = pcall(step.fn, done, acc)
        if not ok then
            acc.crashed = safe(tostring(err), 600)
            done()
        end
        after(step.timeout or 40, function()
            if finished then return end
            acc.timedOut = true
            acc.ranMs = now() - t0
            done()
        end)
    end
    nextStep()
end

---------------------------------------------------------------------------
-- Handshake: say hello through the log, then wait for the helper's answer in a slot.

-- Popups for blocked actions. The default interface answers a forbidden call with a
-- "disable this addon?" dialog. The probe provokes such calls on purpose, so while a stage
-- runs the dialog is held back and the events are only recorded.
local function holdBlockedPopups()
    if P.blockedWatcher then return end
    P.blocked = { n = 0 }
    local watcher = CreateFrame("Frame")
    P.blockedRegistered = { forbidden = pcall(watcher.RegisterEvent, watcher, "ADDON_ACTION_FORBIDDEN"),
        blocked = pcall(watcher.RegisterEvent, watcher, "ADDON_ACTION_BLOCKED") }
    watcher:SetScript("OnEvent", function(_, event, addon, func)
        if P.blocked.n >= 20 then return end
        P.blocked.n = P.blocked.n + 1
        P.blocked[P.blocked.n] = { event = event, addon = safe(addon), func = safe(func), ms = now() }
    end)
    P.blockedHeld = {}
    for _, event in ipairs({ "ADDON_ACTION_FORBIDDEN", "ADDON_ACTION_BLOCKED" }) do
        local ok, registered = pcall(UIParent.IsEventRegistered, UIParent, event)
        if ok and registered then
            P.blockedHeld[#P.blockedHeld + 1] = event
            pcall(UIParent.UnregisterEvent, UIParent, event)
        end
    end
    P.blockedWatcher = watcher
end

local function releaseBlockedPopups()
    if not P.blockedWatcher then return end
    for _, event in ipairs(P.blockedHeld) do pcall(UIParent.RegisterEvent, UIParent, event) end
    P.blockedWatcher:UnregisterAllEvents()
    P.blockedWatcher = nil
end

---------------------------------------------------------------------------
-- Handshake: say hello through the log, then wait for the helper's answer in a slot.

function P:Handshake(onResult)
    P.handshakeAttempt = (P.handshakeAttempt or 0) + 1
    local base = SLOT.handshake[P.handshakeAttempt]
    local hello = { stage = P.stage, lastAckId = DB.lastAckId or 0, ring = RING, combat = inCombat(),
        build = try(GetBuildInfo), reloading = P.isReloadingUi and true or false, probe = P.version,
        attempt = P.handshakeAttempt }
    P:Status("Saying hello to the helper program...")
    send("hello0", hello, true) -- no padding: shows whether a lone line reaches the disk
    after(3, function()
        send("hello", hello)
        local tries = 0
        local function poll()
            tries = tries + 1
            if tries > SLOT.handshakeSize then return onResult(nil) end
            local res, got = loadSlot(base + tries - 1)
            P.handshake[#P.handshake + 1] = { slot = res.slot, load = res.load, kind = res.kind, ms = res.ms }
            local data = got and got.kind == "ack" and type(got.data) == "table" and got.data or nil
            if data and data.run == RUN and type(data.id) == "number" and data.id > (DB.lastAckId or 0) then
                DB.lastAckId = data.id
                send("acked", { id = data.id, slot = res.slot, tries = tries })
                return onResult(data)
            end
            if tries == 4 then
                -- Second way to say hello, in case the log lane is closed: a new screenshot file.
                P.helloShot = try(Screenshot)
            end
            after(3, poll)
        end
        after(3, poll)
    end)
end

-- Runs the handshake; with no answer the player can retry twice (the helper may not be
-- running yet). After that the stage runs with the tests that need no helper.
function P:Connect(onResult)
    holdBlockedPopups()
    P:Handshake(function(ack)
        if ack or P.handshakeAttempt >= #SLOT.handshake then return onResult(ack) end
        P:Status("No answer from the helper program on this computer.\n\nTell Claude, wait until it says the "
            .. "helper is running, then click Retry. (" .. (#SLOT.handshake - P.handshakeAttempt) .. " tries left; "
            .. "after that the probe runs only the tests that need no helper.)")
        P:Button("Retry", function()
            P:Button(nil)
            P:Connect(onResult)
        end)
    end)
end

---------------------------------------------------------------------------
-- Stage A tests

local API_NAMES = {
    "loadstring", "debugstack", "debuglocals", "debugprofilestop", "seterrorhandler", "geterrorhandler",
    "issecretvalue", "hooksecurefunc", "Screenshot", "ReloadUI", "UIReload", "C_UI.Reload",
    "C_Log.LogMessage", "C_Log.LogErrorMessage", "C_Log.LogWarningMessage", "C_Log.LogMessageWithPriority",
    "C_AddOns.LoadAddOn", "C_AddOns.DoesAddOnExist", "C_AddOns.GetAddOnMetadata", "C_AddOns.EnableAddOn",
    "C_UIFileAsset.IsKnownFile", "C_UIFileAsset.IsLooseFile",
    "C_EncodingUtil.SerializeJSON", "C_EncodingUtil.DeserializeJSON", "C_EncodingUtil.CompressString",
    "C_EncodingUtil.DecompressString", "C_EncodingUtil.EncodeBase64", "C_EncodingUtil.DecodeBase64",
    "C_EncodingUtil.SerializeCBOR", "C_EncodingUtil.DeserializeCBOR", "C_EncodingUtil.EncodeHex",
    "PlaySoundFile", "StopSound", "GetPhysicalScreenSize", "C_Timer.After", "C_Timer.NewTicker",
    "APIDocumentation", "AddonList", "GetFramerate", "GetTimePreciseSec",
}

local function resolve(path)
    local value = _G
    for part in path:gmatch("[^.]+") do
        if type(value) ~= "table" then return nil end
        value = value[part]
    end
    return value
end

local function functionNames(t)
    if type(t) ~= "table" then return nil end
    local names = {}
    for k, v in pairs(t) do
        if type(k) == "string" and type(v) == "function" then names[#names + 1] = k end
    end
    table.sort(names)
    return table.concat(names, " ")
end

local function stepEnv(done, acc)
    acc.build = try(GetBuildInfo)
    acc.locale = try(GetLocale)
    acc.epoch, acc.run, acc.ringSize, acc.probeVersion = time(), RUN, RING, P.version
    acc.combat = inCombat()

    local t0 = now()
    acc.numAddOns = try(NumFn)
    local count, loaded = tonumber(first(acc.numAddOns)) or 0, 0
    for i = 1, count do
        if first(try(IsLoadedFn, i)) then loaded = loaded + 1 end
    end
    acc.enumerateMs, acc.loadedCount = now() - t0, loaded

    acc.api = {}
    for _, name in ipairs(API_NAMES) do acc.api[name] = type(resolve(name)) end
    acc.namespaces = {
        C_Log = functionNames(C_Log), C_EncodingUtil = functionNames(C_EncodingUtil),
        C_UIFileAsset = functionNames(C_UIFileAsset), C_AddOns = functionNames(C_AddOns),
        C_UI = functionNames(C_UI),
    }
    acc.cvars = {}
    for _, name in ipairs({ "screenshotFormat", "screenshotQuality", "Sound_EnableAllSound", "Sound_EnableSFX",
        "Sound_MasterVolume", "maxFPSBk", "scriptErrors", "uiScale", "useUiScale" }) do
        acc.cvars[name] = safe(getCVar(name))
    end
    acc.screen = { physical = try(GetPhysicalScreenSize), width = try(GetScreenWidth), height = try(GetScreenHeight),
        uiScale = try(UIParent.GetEffectiveScale, UIParent) }
    acc.ring = {
        first = { exists = try(ExistsFn, slotName(1)), info = try(InfoFn, slotName(1)) },
        last = { exists = try(ExistsFn, slotName(RING)), info = try(InfoFn, slotName(RING)) },
        group = try(MetaFn, slotName(1), "Group"), category = try(MetaFn, slotName(1), "Category"),
    }
    done()
end

-- E4: which log calls reach the disk without filler, and how large is the buffer?
local function stepLogFlush(done, acc)
    local L = C_Log or {}
    local prio = (Enum and Enum.LogPriority) or {}
    local prefix = "WCPT " .. RUN .. " " .. P.session .. " "
    acc.priorities = copyEnum(prio)
    acc.calls = {}
    local marks = {
        { "m1-normal", function(s) return L.LogMessage(s) end },
        { "m2-warning", function(s) return L.LogWarningMessage(s) end },
        { "m3-error", function(s) return L.LogErrorMessage(s) end },
        { "m4-prio-debug", function(s) return L.LogMessageWithPriority(prio.Debug or 30, s) end },
        { "m5-prio-spam", function(s) return L.LogMessageWithPriority(prio.Spam or 40, s) end },
        { "m6-prio-warning", function(s) return L.LogMessageWithPriority(prio.Warning or 3, s) end },
        { "m7-prio-error", function(s) return L.LogMessageWithPriority(prio.Error or 2, s) end },
        { "m8-charset", function(s)
            return L.LogMessage(s .. ' {"k":"v|w","list":[1,2],"u":"\195\169\230\188\162"} tab[\t] end')
        end },
    }
    local fns = {}
    for _, mark in ipairs(marks) do
        fns[#fns + 1] = function()
            local ok, err = pcall(mark[2], prefix .. mark[1] .. " " .. time())
            acc.calls[mark[1]] = { ok = ok, err = (not ok) and safe(tostring(err), 300) or nil, ms = now() }
        end
    end
    fns[#fns + 1] = function()
        rawlog(prefix .. "m9-before-pad " .. time())
        pad()
    end
    chain(fns, 2, function()
        -- 200 numbered lines of about 1,000 bytes, one every 40 ms, no filler.
        -- The helper watches how the file grows; the jumps show the buffer size.
        local i = 0
        local filler = string.rep("b", 960)
        local ticker
        ticker = C_Timer.NewTicker(0.04, function()
            i = i + 1
            rawlog(string.format("WCPB %s %d %04d %s", RUN, P.session, i, filler))
            if i >= 200 then
                ticker:Cancel()
                after(2, function()
                    rawlog(prefix .. "m10-buffer-end " .. time())
                    pad()
                    acc.bufferLines = i
                    done()
                end)
            end
        end)
    end)
end

-- E2: what does LoadAddOn do with slot files changed after login?
local function stepSlots(done, acc)
    installErrorTap()
    acc.results = {}
    local order = {
        { "fresh", SLOT.fresh }, { "untouched", SLOT.untouched }, { "empty", SLOT.empty },
        { "missing", SLOT.missing }, { "syntax", SLOT.syntax }, { "runtime", SLOT.runtime },
        { "ticking1", SLOT.ticking }, { "big256k", SLOT.big256k }, { "big2m", SLOT.big2m },
        { "module", SLOT.module }, { "bomcrlf", SLOT.bomcrlf },
    }
    local fns = {}
    for _, item in ipairs(order) do
        fns[#fns + 1] = function()
            local res, got = loadSlot(item[2])
            if item[1] == "module" and got and type(got.data) == "table" and type(got.data.code) == "string" then
                res.moduleRun = runModule(got.data)
            end
            acc.results[item[1]] = res
        end
    end
    fns[#fns + 1] = function()
        acc.results.absent = { load = try(LoadAddOnFn, "WowCopilotProbe_Slot_NOPE"),
            exists = try(ExistsFn, "WowCopilotProbe_Slot_NOPE") }
    end
    chain(fns, 0.4, function()
        after(2.5, function()
            -- Same slot again; its file has changed on disk since the first load.
            acc.results.ticking2 = loadSlot(SLOT.ticking)
            acc.errorsSeen = P.errorTap and P.errorTap.seen or nil
            done()
        end)
    end)
end

-- E8: error text, stacks and chunk names for code compiled with loadstring.
local function stepErrors(done, acc)
    local code = "local a = 1\nlocal t = nil\nreturn t.field\n"
    acc.chunk = {}
    for _, name in ipairs({ "@Interface/AddOns/MyAddon/modules/Clock.lua", "=wcp:Clock", "Clock chunk", "" }) do
        local rec = {}
        local fn, err
        if name == "" then fn, err = loadstring(code) else fn, err = loadstring(code, name) end
        rec.compiled, rec.compileErr = fn ~= nil, safe(err, 300)
        if fn then
            local ok, msg = pcall(fn)
            rec.ok, rec.msg = ok, safe(msg, 300)
        end
        acc.chunk[name == "" and "(none)" or name] = rec
    end
    local bad, badErr = loadstring("local = 5", "@Interface/AddOns/MyAddon/modules/Bad.lua")
    acc.syntax = { compiled = bad ~= nil, err = safe(badErr, 300) }
    acc.xpcall = runModule({ name = "Interface/AddOns/MyAddon/modules/Deep.lua", code = table.concat({
        "local function inner(v)", "  local label = 'x'", "  return v.missing.deeper, label", "end",
        "local function outer()", "  return inner({})", "end", "return outer()", "" }, "\n") })

    acc.events = {}
    local watcher = CreateFrame("Frame")
    for _, event in ipairs({ "LUA_WARNING", "ADDON_ACTION_BLOCKED", "ADDON_ACTION_FORBIDDEN",
        "MACRO_ACTION_BLOCKED", "MACRO_ACTION_FORBIDDEN" }) do
        acc.events[event] = pcall(watcher.RegisterEvent, watcher, event)
    end
    watcher:UnregisterAllEvents()

    installErrorTap()
    local tap = P.errorTap
    acc.tapSet, acc.previousHandler = tap.set, type(tap.prev)
    local before = #tap.seen
    C_Timer.After(0, function() error("WCP intentional test error (E8)") end)
    after(1, function()
        removeErrorTap()
        acc.caught = { n = 0 }
        for i = before + 1, #tap.seen do
            acc.caught.n = acc.caught.n + 1
            acc.caught[acc.caught.n] = tap.seen[i]
        end
        acc.seenTotal, acc.restored = #tap.seen, tap.restored and true or false
        done()
    end)
end

local SIG_FILES = { "s1.mp3", "s2.mp3", "s3.mp3", "s4.mp3", "s5.mp3", "nope.mp3",
    "t1.tga", "t2.tga", "t3.tga", "t4.tga", "t5.tga", "nope.tga", "k1.txt", "k2.txt", "k3.txt" }

-- E3: can the addon notice a file that the helper created, removed or rewrote after login?
local function stepSignals(done, acc)
    acc.cvars = { all = safe(getCVar("Sound_EnableAllSound")), sfx = safe(getCVar("Sound_EnableSFX")),
        master = safe(getCVar("Sound_MasterVolume")) }
    local function play(path)
        local res = try(PlaySoundFile, path, "Master")
        if res.ok and res.v[2] ~= nil then pcall(StopSound, res.v[2]) end
        return res
    end
    local function texture(file)
        local tex = P.holder:CreateTexture(nil, "ARTWORK")
        tex:SetPoint("CENTER")
        local rec = { set = try(tex.SetTexture, tex, SIG .. file), ms = now() }
        after(0.7, function()
            rec.size = try(tex.GetSize, tex)
            rec.loaded = try(tex.IsObjectLoaded, tex)
            rec.path = try(tex.GetTexture, tex)
            tex:Hide()
        end)
        return rec
    end
    local known = C_UIFileAsset and C_UIFileAsset.IsKnownFile
    local loose = C_UIFileAsset and C_UIFileAsset.IsLooseFile

    acc.sound, acc.texture, acc.known, acc.loose = {}, {}, {}, {}
    for _, file in ipairs(SIG_FILES) do
        if file:find("%.mp3$") then acc.sound[file] = play(SIG .. file) end
        if file:find("%.tga$") then acc.texture[file] = texture(file) end
        acc.known[file] = try(known, SIG .. file)
        acc.loose[file] = try(loose, SIG .. file)
    end
    acc.soundForwardSlash = play("Interface/AddOns/WowCopilotProbe/sig/s1.mp3")

    -- s5.mp3 and t5.tga keep changing on disk while these samples are taken.
    acc.toggle = { sound = { n = 0 }, texture = { n = 0 }, known = { n = 0 } }
    local fns = {}
    for i = 1, 6 do
        fns[i] = function()
            local res = play(SIG .. "s5.mp3")
            acc.toggle.sound[i] = { ms = now(), epoch = time(), result = res }
            acc.toggle.known[i] = try(known, SIG .. "s5.mp3")
            acc.toggle.texture[i] = texture("t5.tga")
            acc.toggle.sound.n, acc.toggle.known.n, acc.toggle.texture.n = i, i, i
        end
    end
    chain(fns, 1.3, function() after(1, done) end)
end

-- E9: the client's built-in encoders.
local function stepEncoding(done, acc)
    local E = C_EncodingUtil
    if type(E) ~= "table" then
        acc.missing = true
        return done()
    end
    local sample = { name = "wow-copilot", list = { 1, 2, 3 }, flag = true, num = 0.5,
        nested = { text = "quote\" slash\\ unicode \195\169" } }
    acc.json = try(E.SerializeJSON, sample)
    local jsonText = first(acc.json)
    if type(jsonText) == "string" and type(E.DeserializeJSON) == "function" then
        local ok, back = pcall(E.DeserializeJSON, jsonText)
        local good = ok and type(back) == "table"
        acc.jsonBack = { ok = ok, err = (not ok) and safe(tostring(back), 300) or nil,
            name = good and safe(back.name) or nil,
            listLen = good and type(back.list) == "table" and #back.list or nil,
            nestedText = good and type(back.nested) == "table" and back.nested.text == sample.nested.text or false }
    end
    local text = string.rep("wow-copilot probe ", 64)
    acc.deflate = { sourceLen = #text, sourceSum = adler32(text) }
    if type(E.CompressString) == "function" then
        local ok, packed = pcall(E.CompressString, text)
        acc.deflate.ok = ok
        if ok and type(packed) == "string" then
            acc.deflate.len = #packed
            acc.deflate.b64 = try(E.EncodeBase64, packed)
            if type(E.DecompressString) == "function" then
                local okBack, unpacked = pcall(E.DecompressString, packed)
                acc.deflate.roundTrip = okBack and unpacked == text
            end
        else
            acc.deflate.err = safe(tostring(packed), 300)
        end
    end
    acc.b64 = try(E.EncodeBase64, "any carnal pleas")
    acc.b64Back = try(E.DecodeBase64, "YW55IGNhcm5hbCBwbGVhcw==")
    if type(E.SerializeCBOR) == "function" then
        local ok, cbor = pcall(E.SerializeCBOR, sample)
        acc.cbor = { ok = ok, err = (not ok) and safe(tostring(cbor), 300) or nil,
            b64 = ok and type(cbor) == "string" and try(E.EncodeBase64, cbor) or nil }
    end
    acc.hex = try(E.EncodeHex, "wcp")
    acc.enums = { CompressionMethod = copyEnum(Enum and Enum.CompressionMethod),
        CompressionLevel = copyEnum(Enum and Enum.CompressionLevel),
        Base64Variant = copyEnum(Enum and Enum.Base64Variant) }
    done()
end

local TRICKY = "quote\" backslash\\ newline\n tab\t cr\r utf8 \195\169\230\188\162 end"

-- E7, first half: put a large payload into SavedVariables. Stage B checks it after the reload.
local function stepSavedVarsWrite(done, acc)
    local t0 = now()
    local fill = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRST"
    local rows = {}
    for i = 1, 16384 do rows[i] = string.format("%07d|", i) .. fill end
    local big = table.concat(rows)
    local list = {}
    for i = 1, 5000 do list[i] = { id = i, name = "item" .. i, on = i % 2 == 0 } end
    DB.payload = { big = big, tricky = TRICKY, nested = { a = { b = { c = { d = { e = "deep" } } } } },
        numbers = { 1, -1, 0.1, 1e15, 9007199254740991, 1 / 3 }, list = list }
    DB.payloadCheck = { bigLen = #big, bigSum = adler32(big), trickySum = adler32(TRICKY), listLen = #list }
    acc.check, acc.buildMs = DB.payloadCheck, now() - t0
    done()
end

local function verifyPayload()
    local payload, check = DB.payload, DB.payloadCheck
    local out = { present = type(payload) == "table", check = check }
    if out.present and type(check) == "table" then
        local t0 = now()
        out.bigLen = type(payload.big) == "string" and #payload.big or nil
        out.bigOk = type(payload.big) == "string" and #payload.big == check.bigLen and adler32(payload.big) == check.bigSum
        out.trickyOk = type(payload.tricky) == "string" and adler32(payload.tricky) == check.trickySum
        local okDeep, deep = pcall(function() return payload.nested.a.b.c.d.e end)
        out.nestedOk = okDeep and deep == "deep"
        out.numbers = payload.numbers
        out.listOk = type(payload.list) == "table" and #payload.list == check.listLen
            and type(payload.list[5000]) == "table" and payload.list[5000].name == "item5000"
        out.verifyMs = now() - t0
    end
    DB.payload = nil -- keeps the saved file small from here on
    return out
end

local function swatchGeometry()
    local s = P.swatch
    return { rect = try(s.GetRect, s), scaledRect = try(s.GetScaledRect, s), scale = try(s.GetEffectiveScale, s),
        screenWidth = try(GetScreenWidth), screenHeight = try(GetScreenHeight),
        physical = try(GetPhysicalScreenSize), uiScale = try(UIParent.GetEffectiveScale, UIParent) }
end

-- E5: screenshots taken from a timer, with no key or mouse event behind them.
local function stepScreenshots(done, acc)
    acc.shots = { n = 0 }
    acc.original = { format = safe(getCVar("screenshotFormat")), quality = safe(getCVar("screenshotQuality")) }
    DB.cvarRestore = { screenshotFormat = acc.original.format, screenshotQuality = acc.original.quality }

    local current
    local frames, frameTotal = 0, 0
    local watcher = CreateFrame("Frame")
    acc.registered = {}
    for _, event in ipairs({ "SCREENSHOT_STARTED", "SCREENSHOT_SUCCEEDED", "SCREENSHOT_FAILED" }) do
        acc.registered[event] = pcall(watcher.RegisterEvent, watcher, event)
    end
    watcher:SetScript("OnEvent", function(_, event)
        if current and current.events.n < 8 then
            current.events.n = current.events.n + 1
            current.events[current.events.n] = { event = event, ms = now() - current.t0 }
        end
    end)
    watcher:SetScript("OnUpdate", function(_, elapsed)
        frames, frameTotal = frames + 1, frameTotal + elapsed
        if current and elapsed > current.maxFrame then current.maxFrame = elapsed end
    end)

    local function shot(label, format, quality, withSwatch, twice)
        return function()
            local set = {}
            if format then set.format = setCVar("screenshotFormat", format) end
            if quality then set.quality = setCVar("screenshotQuality", quality) end
            if withSwatch then P.swatch:Show() else P.swatch:Hide() end
            -- Half a second lets the setting apply and the rectangle get drawn.
            after(0.5, function()
                current = { label = label, epoch = time(), t0 = now(), events = { n = 0 }, maxFrame = 0, set = set,
                    format = safe(getCVar("screenshotFormat")), quality = safe(getCVar("screenshotQuality")),
                    combat = inCombat() }
                if withSwatch then current.swatch = swatchGeometry() end
                acc.shots.n = acc.shots.n + 1
                acc.shots[acc.shots.n] = current
                local rec = current
                rec.call = try(Screenshot)
                rec.callMs = now() - rec.t0
                if twice then
                    after(0.1, function() rec.call2 = try(Screenshot) end)
                end
            end)
        end
    end

    chain({
        shot("default"),
        shot("tga-swatch", "tga", nil, true),
        shot("png-swatch", "png", nil, true),
        shot("jpeg-q3", "jpeg", "3"),
        shot("jpeg-q10", "jpeg", "10"),
        shot("double", nil, nil, false, true),
    }, 2.6, function()
        P.swatch:Hide()
        watcher:SetScript("OnUpdate", nil)
        watcher:UnregisterAllEvents()
        acc.restore = { format = setCVar("screenshotFormat", acc.original.format),
            quality = setCVar("screenshotQuality", acc.original.quality) }
        DB.cvarRestore = nil
        acc.averageFrame = frames > 0 and frameTotal / frames or nil
        done()
    end)
end

local function look(name)
    return { exists = try(ExistsFn, name), info = try(InfoFn, name), loaded = try(IsLoadedFn, name) }
end

-- E1 as seen in one UI session. Stage A runs it before the reload, stage B after.
local function lateState(acc)
    acc.numAddOns = try(NumFn)
    acc.lateA = look("WowCopilotProbe_LateA")
    acc.lateA.flag = safe(WowCopilotProbeLateA)
    acc.lateB = look("WowCopilotProbe_LateB")
    acc.lateB.load = try(LoadAddOnFn, "WowCopilotProbe_LateB")
    acc.lateB.flag = safe(WowCopilotProbeLateB)
    acc.lateSlot = loadSlot(SLOT.late)
    acc.edit = { a = safe(WowCopilotProbeEdit_A), b = safe(WowCopilotProbeEdit_B),
        rev = try(MetaFn, "WowCopilotProbe_Edit", "X-Probe-Rev"), info = try(InfoFn, "WowCopilotProbe_Edit") }
    acc.editLoD = { load = try(LoadAddOnFn, "WowCopilotProbe_EditLoD") }
    acc.editLoD.a, acc.editLoD.b = safe(WowCopilotProbeEditLoD_A), safe(WowCopilotProbeEditLoD_B)
    acc.editLoD.rev = try(MetaFn, "WowCopilotProbe_EditLoD", "X-Probe-Rev")
end

local function stepPreReload(done, acc)
    lateState(acc)
    done()
end

-- E6: does any reload call work without a key or mouse event? Each call is tried from a
-- timer. If one works the interface reloads here and stage B reads DB.reloadAttempt.
local function stepReloadAttempts(done, acc)
    acc.combat = inCombat()
    if acc.combat then
        acc.skipped = "in combat"
        return done()
    end
    local blockedBefore = P.blocked and P.blocked.n or 0

    DB.stage = "B" -- from here on, a reload leads into stage B
    acc.attempts = { n = 0 }
    local calls = { { "C_UI.Reload", C_UI and C_UI.Reload }, { "ReloadUI", ReloadUI }, { "UIReload", UIReload } }
    local fns = {}
    for _, call in ipairs(calls) do
        fns[#fns + 1] = function()
            local rec = { name = call[1], exists = type(call[2]) == "function", ms = now() }
            acc.attempts.n = acc.attempts.n + 1
            acc.attempts[acc.attempts.n] = rec
            if rec.exists then
                DB.reloadAttempt = { name = call[1], hardware = false, epoch = time() }
                local ok, err = pcall(call[2])
                rec.ok, rec.err = ok, (not ok) and safe(tostring(err), 300) or nil
            end
        end
    end
    chain(fns, 2, function()
        -- Still here, so none of them reloaded the interface.
        DB.reloadAttempt = nil
        acc.survived = true
        acc.blockedEvents = (P.blocked and P.blocked.n or 0) - blockedBefore
        done()
    end)
end

---------------------------------------------------------------------------
-- Stage B tests (after the first reload)

local function stepPostReload(done, acc)
    local attempt = DB.reloadAttempt
    acc.reloadAttempt = attempt and { name = safe(attempt.name), hardware = attempt.hardware and true or false,
        seconds = type(attempt.epoch) == "number" and time() - attempt.epoch or nil } or false
    DB.reloadAttempt = nil
    acc.isReloadingUi, acc.isInitialLogin = P.isReloadingUi and true or false, P.isInitialLogin and true or false
    lateState(acc)
    acc.savedVars = verifyPayload()
    acc.ringReset = loadSlot(SLOT.fresh) -- used in stage A; a reload should make it loadable again
    done()
end

-- E10: how the slot addons show up in the AddOns list.
local function stepAddonList(done, acc)
    acc.meta = { group = try(MetaFn, slotName(1), "Group"), category = try(MetaFn, slotName(1), "Category"),
        probeGroup = try(MetaFn, ADDON_NAME, "Group") }
    acc.numAddOns = try(NumFn)
    if AddonList == nil then acc.loadBlizzard = try(LoadAddOnFn, "Blizzard_AddOnList") end
    local list = AddonList
    if type(list) ~= "table" or type(list.Show) ~= "function" or inCombat() then
        acc.list = "unavailable"
        return done()
    end
    local wasShown = list:IsShown()
    acc.show = try(list.Show, list)
    after(1.2, function()
        acc.shot = { epoch = time(), call = try(Screenshot) }
        after(1.6, function()
            if not wasShown then pcall(list.Hide, list) end
            done()
        end)
    end)
end

-- E2 and E4 over time: a slot load and a padded log message every 3 seconds. The player is
-- asked to switch to another window meanwhile, which shows whether both lanes work in the background.
local function stepSoak(done, acc)
    acc.maxFPSBk = safe(getCVar("maxFPSBk"))
    acc.ticks = { n = 0 }
    local i = 0
    local function tick()
        i = i + 1
        local res, got = loadSlot(SLOT.soakFirst + i - 1)
        local rec = { i = i, epoch = time(), ms = now(), fps = first(try(GetFramerate)), combat = inCombat(),
            slot = { load = res.load, kind = res.kind, ms = res.ms,
                id = got and type(got.data) == "table" and safe(got.data.id) or nil } }
        acc.ticks.n = i
        acc.ticks[i] = rec
        send("soak", rec)
        P:Status(string.format("Background test, %d of 10.\n\nSwitch to another window now for about 20 seconds, "
            .. "then come back. This shows whether the connection keeps working while the game is in the background.", i))
        if i >= SLOT.soakLast - SLOT.soakFirst + 1 then return done() end
        after(3, tick)
    end
    tick()
end

-- E4: how long may one log line be? Each length is announced first, with filler,
-- so the helper knows which line was being written if anything goes wrong.
local function stepLongLines(done, acc)
    if not (P.ack and P.ack.via == "log") then
        acc.skipped = "log lane not confirmed"
        return done()
    end
    acc.sent = { n = 0 }
    local fns = {}
    for _, len in ipairs({ 4000, 8000, 16000, 32000 }) do
        fns[#fns + 1] = function()
            send("longline-next", { len = len })
            local head = string.format("WCPL %s %d %06d B", RUN, P.session, len)
            local line = head .. string.rep("L", len - #head - 1) .. "E"
            local ok, err = rawlog(line)
            acc.sent.n = acc.sent.n + 1
            acc.sent[acc.sent.n] = { len = #line, ok = ok, err = (not ok) and safe(tostring(err), 300) or nil }
            pad()
        end
    end
    chain(fns, 1, done)
end

local function onCombatStart()
    if P.combatTested or P.stage ~= "B" or not P.stageRunning then return end
    P.combatTested = true
    after(1.5, function()
        local rec = { epoch = time(), inCombat = inCombat() }
        rec.slot = loadSlot(SLOT.combat)
        rec.shot = try(Screenshot)
        P:Report("combat", rec)
    end)
end

---------------------------------------------------------------------------
-- Stages

local function reloadNow()
    DB.reloadAttempt = { name = "C_UI.Reload", hardware = true, epoch = time() }
    local ok = pcall(C_UI and C_UI.Reload or ReloadUI)
    if not ok then ok = pcall(ReloadUI) end
    if not ok then P:Status("The button could not reload the interface. Please type /reload in chat.") end
end

function P:RunStageA()
    if P.stageRunning then return end
    if inCombat() then
        P:Status("You are in combat. Click Start again when combat ends.")
        return
    end
    P.stageRunning = true
    P:Button(nil)
    P:Connect(function(ack)
        P.ack = ack
        P:Report("handshake", { ack = ack and summarize(ack) or false, tries = P.handshake, helloShot = P.helloShot,
            attempts = P.handshakeAttempt })
        P:RunSteps({
            { name = "env", label = "Reading client information...", fn = stepEnv },
            { name = "logflush", label = "Testing the log file lane (about 30 seconds)...", fn = stepLogFlush, timeout = 70 },
            { name = "slots", label = "Testing live code loading. A few Lua errors are expected here.", fn = stepSlots, timeout = 40 },
            { name = "errors", label = "Testing error reports. One Lua error is expected here.", fn = stepErrors },
            { name = "signals", label = "Testing file signals...", fn = stepSignals, timeout = 40 },
            { name = "encoding", label = "Testing built-in encoders...", fn = stepEncoding },
            { name = "savedvars", label = "Preparing saved data...", fn = stepSavedVarsWrite },
            { name = "screenshots", label = "Taking seven screenshots (the settings are put back afterwards)...",
                fn = stepScreenshots, timeout = 50 },
            { name = "prereload", label = "Checking files added after login...", fn = stepPreReload },
            { name = "reloadcalls", label = "Trying to reload without a click. The screen may reload by itself.",
                fn = stepReloadAttempts, timeout = 30 },
        }, function()
            P.stageRunning = false
            P:Report("blocked", { events = P.blocked, registered = P.blockedRegistered })
            releaseBlockedPopups()
            P:Status("Stage 1 of 2 is finished.\n\nClick the button to reload the interface. Stage 2 then starts by itself.")
            P:Button("Reload (1 of 2)", reloadNow)
        end)
    end)
end

function P:RunStageB()
    if P.stageRunning then return end
    P.stageRunning = true
    P:Button(nil)
    P:Connect(function(ack)
        P.ack = ack
        P:Report("handshake", { ack = ack and summarize(ack) or false, tries = P.handshake, helloShot = P.helloShot,
            attempts = P.handshakeAttempt })
        P:RunSteps({
            { name = "postreload", label = "Checking what the reload picked up...", fn = stepPostReload },
            { name = "addonlist", label = "Looking at the AddOns list (it opens for a moment)...", fn = stepAddonList, timeout = 20 },
            { name = "soak", label = "Background test...", fn = stepSoak, timeout = 60 },
            { name = "longlines", label = "Testing long log lines...", fn = stepLongLines, timeout = 30 },
        }, function()
            P:Report("blocked", { events = P.blocked, registered = P.blockedRegistered })
            releaseBlockedPopups()
            P:Status("Almost done.\n\nOptional: fight any enemy for a few seconds to test in-combat behaviour.\n"
                .. "Then click the button to reload one last time and save the results.")
            P:Button("Finish (reload 2 of 2)", function()
                P.stageRunning = false
                DB.stage = "C"
                reloadNow()
            end)
        end)
    end)
end

function P:RunStageC()
    P.stageRunning = true
    DB.stage = "done"
    send("done", { sessions = P.session, notes = DB.notes })
    P:Status("The probe is complete and the results are saved.\n\nYou can keep playing. "
        .. "Tell Claude it is done; Claude will remove this addon.")
    P:Button("Close", function() P.panel:Hide() end)
end

local function start()
    if P.started then return end
    P.started = true
    if type(DB.cvarRestore) == "table" then
        -- An earlier session stopped between changing and restoring these settings.
        for name, value in pairs(DB.cvarRestore) do
            if type(value) == "string" then setCVar(name, value) end
        end
        DB.cvarRestore = nil
    end
    buildPanel()
    if RING == 0 then
        P:Status("This copy was not installed by the helper program (no run id). Nothing will be tested.")
        return
    end
    if P.stage == "A" then
        P:Status("This checks what the game allows for the wow-copilot tool. It takes about 4 minutes and "
            .. "two interface reloads. It sends no chat and does nothing in the world. A few Lua errors are "
            .. "expected.\n\nStand somewhere safe, then click Start.")
        P:Button("Start", function() P:RunStageA() end)
    elseif P.stage == "B" then
        P:Status("Stage 2 of 2 starts in a moment...")
        after(2, function() P:RunStageB() end)
    elseif P.stage == "C" then
        after(2, function() P:RunStageC() end)
    else
        P.panel:Hide()
        print("wow-copilot probe: finished earlier. This addon can be removed.")
    end
end

local events = CreateFrame("Frame")
events:RegisterEvent("ADDON_LOADED")
events:RegisterEvent("PLAYER_ENTERING_WORLD")
events:RegisterEvent("PLAYER_REGEN_DISABLED")
events:SetScript("OnEvent", function(_, event, arg1, arg2)
    if event == "ADDON_LOADED" and arg1 == ADDON_NAME then
        if type(WowCopilotProbeDB) ~= "table" or WowCopilotProbeDB.run ~= RUN then
            WowCopilotProbeDB = { run = RUN, sessions = 0, stage = "A", reports = {}, lastAckId = 0 }
        end
        DB = WowCopilotProbeDB
        DB.reports = type(DB.reports) == "table" and DB.reports or {}
        DB.sessions = (tonumber(DB.sessions) or 0) + 1
        P.session, P.stage = DB.sessions, DB.stage or "A"
    elseif event == "PLAYER_ENTERING_WORLD" then
        if not DB then return end
        P.isInitialLogin, P.isReloadingUi = arg1, arg2
        local ok, err = pcall(start)
        if not ok then
            note("start error: " .. tostring(err))
            print("wow-copilot probe could not start: " .. tostring(err))
        end
    elseif event == "PLAYER_REGEN_DISABLED" then
        pcall(onCombatStart)
    end
end)

SLASH_WCPROBE1 = "/wcprobe"
SlashCmdList["WCPROBE"] = function(message)
    local command = (message or ""):lower():match("^%s*(%S*)")
    if command == "stop" then
        P.stopped = true
        print("wow-copilot probe: stopped. Type /wcprobe reset and reload to start over.")
    elseif command == "reset" then
        WowCopilotProbeDB = nil
        print("wow-copilot probe: saved state cleared. Reload the interface to start over.")
    elseif P.panel then
        P.panel:SetShown(not P.panel:IsShown())
    end
end
