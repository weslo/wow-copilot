-- wow-copilot bridge: the reload prompt and the slash command.
--
-- The client refuses a reload that does not come from a real click or key press, so the
-- bridge never reloads by itself. When Claude Code needs a reload it shows this prompt and
-- the player clicks.

local _, ns = ...
local B = ns.B
local L = B.link

local U = {}
B.ui = U

local prompt

local function buildPrompt()
    local f = CreateFrame("Frame", "WowCopilotReloadPrompt", UIParent)
    f:SetSize(440, 96)
    f:SetPoint("TOP", UIParent, "TOP", 0, -120)
    f:SetFrameStrata("DIALOG")
    f:EnableMouse(true)

    local bg = f:CreateTexture(nil, "BACKGROUND")
    bg:SetAllPoints()
    bg:SetColorTexture(0.05, 0.05, 0.08, 0.92)

    local title = f:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    title:SetPoint("TOP", 0, -10)
    title:SetText("wow-copilot")

    f.text = f:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    f.text:SetPoint("TOP", title, "BOTTOM", 0, -6)
    f.text:SetWidth(410)

    f.reload = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
    f.reload:SetSize(140, 24)
    f.reload:SetPoint("BOTTOMRIGHT", f, "BOTTOM", -6, 10)
    f.reload:SetText("Reload now")
    f.reload:SetScript("OnClick", function()
        local reload = (C_UI and C_UI.Reload) or ReloadUI
        reload()
    end)

    f.later = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
    f.later:SetSize(140, 24)
    f.later:SetPoint("BOTTOMLEFT", f, "BOTTOM", 6, 10)
    f.later:SetText("Not now")
    f.later:SetScript("OnClick", function() U.dismiss() end)
    f:Hide() -- a new frame is shown; this one appears only when it is asked for
    return f
end

-- Shows the prompt, or notes that it is wanted when the player is in a fight: a window that
-- asks for a click has no place there. Returns whether it is on screen now.
function U.showReload(reason)
    prompt = prompt or buildPrompt()
    U.prompt = prompt
    -- Shown as plain text: "|" would start a colour, a texture or a link.
    local text = reason and B.text(reason, 160):gsub("|", "||") or "Claude Code asks for an interface reload to apply changes."
    prompt.text:SetText(text)
    if B.inCombat() then
        U.afterCombat = true
        return false
    end
    prompt:Show()
    return true
end

-- Takes the prompt away, also one that is waiting for a fight to end.
function U.dismiss()
    U.afterCombat = nil
    if prompt then prompt:Hide() end
end

B.on("PLAYER_REGEN_DISABLED", function()
    if prompt and prompt:IsShown() then
        U.afterCombat = true
        prompt:Hide()
    end
end)

B.on("PLAYER_REGEN_ENABLED", function()
    if not U.afterCombat then return end
    U.afterCombat = nil
    if B.enabled() and prompt then prompt:Show() end
end)

local function printStatus()
    B.say(string.format("bridge %s, %s, %d of %d slots left, %d Lua errors this session.",
        B.version, B.enabled() and L.state or "switched off", L.remaining(), B.ring, B.errors.lastId))
end

local function slash(text)
    local word = (text or ""):lower():match("^%s*(%S*)")
    if word == "off" then
        if B.db then B.db.enabled = false end
        L.stop()
        -- Off means off now: nothing that was waiting for a fight to end runs later.
        B.commands.forget()
        U.dismiss()
        B.say("switched off. It stays off until you type /wcp on.")
    elseif word == "on" then
        if B.db then B.db.enabled = true end
        L.wake("user")
        printStatus()
    elseif word == "status" then
        printStatus()
    elseif word == "" then
        -- Reach out to the helper now instead of waiting for the next idle check.
        if B.enabled() then L.wake("user") end
        printStatus()
    else
        B.say("commands: /wcp (connect now), /wcp status, /wcp off, /wcp on")
    end
end

SLASH_WOWCOPILOT1 = "/wcp"
SLASH_WOWCOPILOT2 = "/wowcopilot"
SlashCmdList["WOWCOPILOT"] = slash
U.slash = slash
