-- wow-copilot bridge: what happens when the interface has loaded.
--
-- If the helper was in use shortly before this load (it says so in Session.lua), the bridge
-- sends a boot report: what loaded, and every Lua error raised while loading. Otherwise it
-- stays quiet and only checks a slot now and then, in case a helper shows up.

local _, ns = ...
local B = ns.B
local L = B.link

local Boot = { registry = {}, order = {} }
B.boot = Boot

-- An addon built with wow-copilot may register itself, so the boot report can list its
-- modules. It is optional: such an addon has to work without the bridge.
--   api.ListModules() -> { { name = "Clock", enabled = true, state = "enabled", error = nil }, ... }
function WowCopilot.RegisterWorkspace(name, api)
    if type(name) ~= "string" or type(api) ~= "table" then return false end
    -- The first registration under a name stands for the session. The addon registers while
    -- it loads, so nothing that comes later can take its place.
    if Boot.registry[name] then
        if Boot.registry[name] == api then return true end
        B.count("foreignRegistrations")
        return false
    end
    -- An addon may only register itself: the file that calls this has to live in the folder
    -- of the addon it names. This keeps one addon from taking another's place by mistake. It
    -- does not stop an addon that sets out to: a chunk can be given any name.
    local ok, stack = pcall(debugstack, 2, 6, 0)
    local caller
    for line in (ok and type(stack) == "string" and stack or ""):gmatch("[^\n]+") do
        if not line:find("^%[C%]") and not line:find("WowCopilot/Boot.lua", 1, true) then
            caller = line:gsub("\\", "/"):lower()
            break
        end
    end
    if not caller or not caller:find("addons/" .. name:lower() .. "/", 1, true) then
        B.count("foreignRegistrations")
        return false
    end
    if not Boot.registry[name] then table.insert(Boot.order, name) end
    Boot.registry[name] = api
    return true
end

local function moduleList(api)
    if type(api.ListModules) ~= "function" then return nil end
    local ok, list = pcall(api.ListModules)
    if not ok or type(list) ~= "table" then return nil, B.text(list, 300) end
    local out = { n = 0 }
    for i = 1, math.min(#list, 200) do
        local m = list[i]
        if type(m) == "table" then
            out.n = out.n + 1
            out[out.n] = {
                name = B.text(m.name, 80), enabled = m.enabled and true or false,
                state = m.state ~= nil and B.text(m.state, 40) or nil,
                file = m.file ~= nil and B.text(m.file, 200) or nil,
                error = m.error ~= nil and B.text(m.error, 600) or nil,
            }
        end
    end
    return out
end

function Boot.workspaces()
    local out = {}
    for _, name in ipairs(Boot.order) do
        local api = Boot.registry[name]
        local modules, problem = moduleList(api)
        out[name] = { modules = modules, error = problem, version = type(api.version) == "string" and B.text(api.version, 40) or nil }
    end
    return out
end

function Boot.report()
    local request = B.helper.expectBoot
    if type(request) ~= "number" and type(request) ~= "string" then request = nil end
    return {
        request = request, reload = Boot.reload, initial = Boot.initial, previous = B.previousSession,
        errors = B.errors.since(0, 20), errorCount = B.errors.lastId,
        workspaces = Boot.workspaces(), stats = B.db and B.db.stats or nil,
        seconds = math.floor((GetTime() - B.loadedAt) * 10 + 0.5) / 10,
    }
end

local entered = false

B.on("PLAYER_ENTERING_WORLD", function(isInitialLogin, isReloadingUi)
    if entered then return end -- this event also fires on every loading screen
    entered = true
    Boot.initial = isInitialLogin and true or false
    Boot.reload = isReloadingUi and true or false
    if not B.enabled() then return end
    if B.ring <= 0 then
        B.say("not set up yet. Run the wow-copilot setup command in Claude Code.")
        return
    end
    local age = time() - B.helper.wall
    if B.helper.wall > 0 and age >= -60 and age <= 900 then
        -- Two seconds lets the other addons finish loading, so their errors are in the report.
        B.after(2, function() L.wake("boot", { boot = Boot.report() }) end)
    else
        L.start("dormant")
    end
end)
