-- wow-copilot bridge: fixed, read-only questions about the interface.
--
-- Unlike eval, nothing here runs code from outside. Each question is a preset that reads
-- values through known getters, so the helper can offer it without asking the player.
--
--   frame    one frame or region: size, position, anchors, parent, text, children
--   tree     a frame and the frames below it
--   api      does a function or table exist, and what is in it
--   addons   the addon list
--   cvars    game settings by name
--   focus    what is under the mouse pointer
--   screen   screen size and interface scale

local _, ns = ...
local B = ns.B

local I = {}
B.inspect = I

-- Calls a method by name. Forbidden frames raise an error on any access, so everything
-- goes through pcall.
local function get(object, method, ...)
    local ok, a, b, c, d, e = pcall(function(...) return object[method](object, ...) end, ...)
    if not ok then return nil end
    return a, b, c, d, e
end

-- A value that is safe to send: no secrets, numbers to two decimals, bounded strings.
local function clean(v)
    if v == nil then return nil end
    if B.isSecret(v) then return "<secret>" end
    local kind = type(v)
    if kind == "number" then return math.floor(v * 100 + 0.5) / 100 end
    if kind == "boolean" then return v end
    if kind == "string" then return B.text(v, 300) end
    return "<" .. kind .. ">"
end

local function isFrame(v)
    if type(v) ~= "table" then return false end
    local ok, kind = pcall(function() return v:GetObjectType() end)
    return ok and type(kind) == "string"
end
I.isFrame = isFrame

local function nameOf(frame)
    return clean(get(frame, "GetDebugName") or get(frame, "GetName"))
end
I.nameOf = nameOf

-- Follows a name such as "MinimapCluster.BorderTop" from the globals. Nothing is called.
local function resolve(path)
    if type(path) ~= "string" or path == "" then return nil, "a name is needed" end
    local value = _G
    for key in path:gmatch("[^%.]+") do
        if type(value) ~= "table" then return nil, "there is nothing called " .. B.text(path, 100) end
        local ok, found = pcall(function()
            local direct = value[key]
            if direct == nil and tonumber(key) then return value[tonumber(key)] end
            return direct
        end)
        if not ok or found == nil then return nil, "there is nothing called " .. B.text(path, 100) end
        value = found
    end
    return value
end
I.resolve = resolve

local function describe(frame)
    local out = { name = nameOf(frame), type = clean(get(frame, "GetObjectType")) }
    if get(frame, "IsForbidden") then
        out.forbidden = true
        return out
    end
    out.shown = get(frame, "IsShown") and true or false
    out.visible = get(frame, "IsVisible") and true or false
    local left, bottom, width, height = get(frame, "GetRect")
    if left ~= nil then
        out.rect = { n = 4, clean(left), clean(bottom), clean(width), clean(height) }
    else
        local w, h = get(frame, "GetSize")
        out.size = { n = 2, clean(w), clean(h) }
    end
    out.scale = clean(get(frame, "GetEffectiveScale"))
    out.alpha = clean(get(frame, "GetAlpha"))
    out.strata = clean(get(frame, "GetFrameStrata"))
    out.level = clean(get(frame, "GetFrameLevel"))
    out.protected = get(frame, "IsProtected") and true or nil
    out.mouse = get(frame, "IsMouseEnabled") and true or nil
    local parent = get(frame, "GetParent")
    out.parent = parent ~= nil and nameOf(parent) or nil
    local points = { n = 0 }
    for i = 1, math.min(get(frame, "GetNumPoints") or 0, 8) do
        local point, relativeTo, relativePoint, x, y = get(frame, "GetPoint", i)
        points.n = points.n + 1
        points[points.n] = {
            n = 5, clean(point), relativeTo ~= nil and (nameOf(relativeTo) or "<unnamed>") or "<screen>",
            clean(relativePoint), clean(x), clean(y),
        }
    end
    out.points = points
    out.text = clean(get(frame, "GetText"))
    out.texture = clean(get(frame, "GetTexture"))
    return out
end

local function brief(frame)
    local w, h = get(frame, "GetSize")
    return {
        name = nameOf(frame), type = clean(get(frame, "GetObjectType")), shown = get(frame, "IsShown") and true or false,
        size = { n = 2, clean(w), clean(h) }, text = clean(get(frame, "GetText")),
    }
end

local function gather(frame, method, limit)
    local list = { n = 0 }
    local ok, items = pcall(function() return { frame[method](frame) } end)
    if not ok then return list, 0 end
    for i = 1, math.min(#items, limit) do
        list.n = list.n + 1
        list[list.n] = brief(items[i])
    end
    return list, #items
end

local presets = {}

function presets.frame(cmd)
    local frame, problem = resolve(cmd.name)
    if not frame then return { ok = false, error = problem } end
    if not isFrame(frame) then return { ok = false, error = B.text(cmd.name, 100) .. " is a " .. type(frame) .. ", not a frame" } end
    local out = describe(frame)
    out.children, out.childCount = gather(frame, "GetChildren", 30)
    out.regions, out.regionCount = gather(frame, "GetRegions", 30)
    return { ok = true, frame = out }
end

function presets.tree(cmd)
    local root, problem = resolve(cmd.name)
    if not root then return { ok = false, error = problem } end
    if not isFrame(root) then return { ok = false, error = B.text(cmd.name, 100) .. " is not a frame" } end
    local depthLimit = math.min(type(cmd.depth) == "number" and cmd.depth or 2, 5)
    local budget = 150
    local function node(frame, depth)
        budget = budget - 1
        local out = brief(frame)
        if depth < depthLimit and budget > 0 then
            local ok, kids = pcall(function() return { frame:GetChildren() } end)
            if ok and #kids > 0 then
                out.kids = { n = 0 }
                for i = 1, #kids do
                    if budget <= 0 then
                        out.more = #kids - out.kids.n
                        break
                    end
                    out.kids.n = out.kids.n + 1
                    out.kids[out.kids.n] = node(kids[i], depth + 1)
                end
            end
        end
        return out
    end
    return { ok = true, tree = node(root, 0), truncated = budget <= 0 }
end

function presets.api(cmd)
    local names = type(cmd.names) == "table" and cmd.names or {}
    local out = { n = 0 }
    for i = 1, math.min(#names, 60) do
        local value = resolve(names[i])
        local entry = { name = B.text(names[i], 100), type = type(value) }
        if type(value) == "table" and not isFrame(value) then
            local keys = {}
            for key, item in pairs(value) do
                if type(key) == "string" and #keys < 400 then keys[#keys + 1] = key .. (type(item) == "function" and "()" or "") end
            end
            table.sort(keys)
            entry.count = #keys
            entry.keys = { n = math.min(#keys, 80) }
            for j = 1, entry.keys.n do entry.keys[j] = keys[j] end
        elseif isFrame(value) then
            entry.type = "frame"
            entry.frame = clean(get(value, "GetObjectType"))
        end
        out.n = out.n + 1
        out[out.n] = entry
    end
    return { ok = true, api = out }
end

function presets.addons(cmd)
    local A = C_AddOns or {}
    local count = type(A.GetNumAddOns) == "function" and A.GetNumAddOns() or 0
    local filter = type(cmd.filter) == "string" and cmd.filter:lower() or nil
    local out, slots = { n = 0 }, 0
    for i = 1, count do
        local name, title, _, loadable, reason = A.GetAddOnInfo(i)
        if type(name) == "string" and name:find("^WowCopilot_Slot_") then
            slots = slots + 1
        elseif type(name) == "string" and (not filter or name:lower():find(filter, 1, true)) and out.n < 200 then
            out.n = out.n + 1
            out[out.n] = {
                name = name, title = clean(title), loaded = A.IsAddOnLoaded(i) and true or false,
                loadable = loadable and true or false, reason = clean(reason),
                version = clean(A.GetAddOnMetadata(i, "Version")),
            }
        end
    end
    return { ok = true, addons = out, total = count, slots = slots }
end

function presets.cvars(cmd)
    local getCVar = (C_CVar and C_CVar.GetCVar) or GetCVar
    local getDefault = (C_CVar and C_CVar.GetCVarDefault) or GetCVarDefault
    local names = type(cmd.names) == "table" and cmd.names or {}
    local out = { n = 0 }
    for i = 1, math.min(#names, 60) do
        local name = names[i]
        local okValue, value = pcall(getCVar, name)
        local okDefault, default = pcall(getDefault, name)
        out.n = out.n + 1
        out[out.n] = { name = B.text(name, 80), value = okValue and clean(value) or nil, default = okDefault and clean(default) or nil }
    end
    return { ok = true, cvars = out }
end

function presets.focus()
    local found = {}
    if type(GetMouseFoci) == "function" then
        local ok, list = pcall(GetMouseFoci)
        if ok and type(list) == "table" then found = list end
    elseif type(GetMouseFocus) == "function" then
        local ok, frame = pcall(GetMouseFocus)
        if ok and frame then found = { frame } end
    end
    local out = { n = 0 }
    for i = 1, math.min(#found, 5) do
        local entry = describe(found[i])
        local chain, parent = { n = 0 }, get(found[i], "GetParent")
        while parent ~= nil and chain.n < 8 do
            chain.n = chain.n + 1
            chain[chain.n] = nameOf(parent) or "<unnamed>"
            parent = get(parent, "GetParent")
        end
        entry.parents = chain
        out.n = out.n + 1
        out[out.n] = entry
    end
    return { ok = true, focus = out }
end

function presets.screen()
    local getCVar = (C_CVar and C_CVar.GetCVar) or GetCVar
    local w, h = GetPhysicalScreenSize()
    return {
        ok = true,
        screen = {
            physical = { n = 2, w, h }, ui = { n = 2, clean(UIParent:GetWidth()), clean(UIParent:GetHeight()) },
            scale = clean(UIParent:GetEffectiveScale()), fps = math.floor(GetFramerate() + 0.5),
            uiScale = getCVar("uiScale"), useUiScale = getCVar("useUiScale"),
        },
    }
end

function I.run(cmd)
    local preset = presets[cmd.what]
    if not preset then return { ok = false, error = "unknown question: " .. B.text(cmd.what, 40) } end
    return preset(cmd)
end
