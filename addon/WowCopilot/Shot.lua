-- wow-copilot bridge: asking the game for a screenshot.
--
-- The game writes the image itself, into its Screenshots folder; nothing outside the game
-- looks at the screen. For a picture the helper can cut a frame out of, the bridge switches
-- the screenshot format to TGA for one shot and puts the player's setting back, also after
-- a crash or reload in between.

local _, ns = ...
local B = ns.B

local S = {}
B.shot = S

local getCVar = (C_CVar and C_CVar.GetCVar) or GetCVar
local setCVar = (C_CVar and C_CVar.SetCVar) or SetCVar

local function restore()
    local saved = B.db and B.db.restoreCVars
    if type(saved) ~= "table" then return end
    for name, value in pairs(saved) do pcall(setCVar, name, value) end
    B.db.restoreCVars = nil
end
B.on("PLAYER_LOGIN", restore)

local function finish(ok, why)
    local job = S.busy
    if not job then return end
    S.busy = nil
    restore()
    local w, h = GetPhysicalScreenSize()
    job.done({
        ok = ok, error = (not ok) and why or nil, format = job.format, original = job.original,
        physical = { n = 2, w, h }, rect = job.rect, frame = job.frame, visible = job.visible, at = time(),
    })
end

B.on("SCREENSHOT_SUCCEEDED", function() finish(true) end)
B.on("SCREENSHOT_FAILED", function() finish(false, "the client reported that the screenshot failed") end)

-- options.format: "tga", "png" or "jpeg" for this one shot; nil keeps the player's setting.
-- options.frame: a frame name; its place on screen is reported so the helper can cut it out.
function S.take(options, done)
    if S.busy then return done({ ok = false, error = "another screenshot is in progress" }) end
    local job = { done = done, original = getCVar("screenshotFormat"), format = options.format }
    if options.frame ~= nil then
        local frame, problem = B.inspect.resolve(options.frame)
        if not frame or not B.inspect.isFrame(frame) then
            return done({ ok = false, error = problem or (B.text(options.frame, 100) .. " is not a frame") })
        end
        local ok, left, bottom, width, height = pcall(function() return frame:GetScaledRect() end)
        if not ok or left == nil or B.isSecret(left) or B.isSecret(width) then
            return done({ ok = false, error = "that frame has no readable position on screen; it may never have been shown" })
        end
        job.rect = { n = 4, left, bottom, width, height }
        job.frame = B.inspect.nameOf(frame)
        job.visible = frame:IsVisible() and true or false
    end
    if job.format ~= nil and job.format ~= job.original then
        if B.db then B.db.restoreCVars = { screenshotFormat = job.original } end
        pcall(setCVar, "screenshotFormat", job.format)
    else
        job.format = job.original
    end
    S.busy = job
    -- One frame later, so a changed format setting has taken hold.
    B.after(0.1, function()
        if S.busy ~= job then return end
        local ok, problem = pcall(Screenshot)
        if not ok then finish(false, B.text(problem, 300)) end
    end)
    B.after(6, function()
        if S.busy == job then finish(false, "the client did not report the screenshot within 6 seconds") end
    end)
end
