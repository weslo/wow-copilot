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
--   doc      Blizzard's API documentation for functions, events, tables and systems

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

---------------------------------------------------------------------------
-- Blizzard's own API documentation, as shipped inside the client. It always matches the
-- running build. Loading it takes about a third of a second and 34 MB, once per session.

local docIndex

local function documentation()
    if type(APIDocumentation) ~= "table" and type(APIDocumentation_LoadUI) == "function" then
        pcall(APIDocumentation_LoadUI)
    end
    return type(APIDocumentation) == "table" and APIDocumentation or nil
end

-- "C_Container.GetContainerNumSlots", "UNIT_AURA" or "ItemQuality". The documentation's own
-- GetFullName() gives a coloured chat link, so the name is put together here.
local function docName(entry)
    if entry.Type == "Event" then return entry.LiteralName or entry.Name end
    local namespace = type(entry.System) == "table" and entry.System.Namespace or nil
    if entry.Type == "Function" and type(namespace) == "string" and namespace ~= "" then
        return namespace .. "." .. tostring(entry.Name)
    end
    return tostring(entry.Name)
end

local function buildDocIndex(D)
    local index = { byName = {}, all = {} }
    local function add(kind, entry, name)
        if type(name) ~= "string" then return end
        local item = { kind = kind, entry = entry, name = name }
        index.all[#index.all + 1] = item
        if not index.byName[name:lower()] then index.byName[name:lower()] = item end
    end
    for _, entry in ipairs(D.functions or {}) do add("function", entry, docName(entry)) end
    for _, entry in ipairs(D.events or {}) do add("event", entry, docName(entry)) end
    for _, entry in ipairs(D.tables or {}) do add("table", entry, docName(entry)) end
    for _, entry in ipairs(D.systems or {}) do
        add("system", entry, (type(entry.Namespace) == "string" and entry.Namespace ~= "") and entry.Namespace or entry.Name)
    end
    return index
end

-- "name: Type?" for an argument, a return value or a payload field; "Name = 3" for an enum value.
local function fieldText(field)
    if type(field) ~= "table" then return tostring(field) end
    if field.EnumValue ~= nil then return tostring(field.Name) .. " = " .. tostring(field.EnumValue) end
    local kind = tostring(field.Type or "?")
    if field.InnerType ~= nil then kind = kind .. "<" .. tostring(field.InnerType) .. ">" end
    local text = tostring(field.Name) .. ": " .. kind .. (field.Nilable and "?" or "")
    if field.Default ~= nil then text = text .. " = " .. tostring(field.Default) end
    return text
end

local function fieldList(fields, limit)
    local out = { n = 0 }
    if type(fields) ~= "table" then return out end
    for i = 1, math.min(#fields, limit or 60) do
        out.n = out.n + 1
        out[out.n] = B.text(fieldText(fields[i]), 200)
    end
    return out
end

-- How many entries a documentation list has; lists above are cut off, and a list sent as
-- JSON cannot carry its full length along.
local function count(entries)
    return type(entries) == "table" and #entries or 0
end

-- Every plain value the documentation attaches to an entry besides its name: restrictions
-- such as SecretArguments or SecretWhenAurasRestricted, MayReturnNothing and the like.
local function docFlags(entry)
    local out = {}
    for key, value in pairs(entry) do
        local kind = type(value)
        if (kind == "boolean" or kind == "number" or kind == "string")
            and key ~= "Name" and key ~= "Type" and key ~= "LiteralName" and key ~= "Namespace" then
            out[#out + 1] = tostring(key) .. "=" .. tostring(value)
        end
    end
    table.sort(out)
    local list = { n = math.min(#out, 20) }
    for i = 1, list.n do list[i] = B.text(out[i], 120) end
    return list
end

local function docNotes(entry)
    local notes = entry.Documentation
    if type(notes) == "string" then notes = { notes } end
    local out = { n = 0 }
    if type(notes) ~= "table" then return out end
    for i = 1, math.min(#notes, 8) do
        out.n = out.n + 1
        out[out.n] = B.text(notes[i], 400)
    end
    return out
end

local function nameList(entries, limit)
    local out = { n = 0 }
    if type(entries) ~= "table" then return out end
    for i = 1, math.min(#entries, limit) do
        out.n = out.n + 1
        out[out.n] = B.text(docName(entries[i]), 120)
    end
    return out
end

local function docEntry(item)
    local entry = item.entry
    local out = { kind = item.kind, name = B.text(item.name, 160), flags = docFlags(entry), notes = docNotes(entry) }
    if item.kind == "function" then
        out.arguments = fieldList(entry.Arguments)
        out.returns = fieldList(entry.Returns)
    elseif item.kind == "event" then
        out.payload = fieldList(entry.Payload)
    elseif item.kind == "table" then
        out.type = B.text(entry.Type, 40)
        out.fields = fieldList(entry.Fields, 120)
        out.fieldCount = count(entry.Fields)
    elseif item.kind == "system" then
        out.functions = nameList(entry.Functions, 200)
        out.events = nameList(entry.Events, 100)
        out.tables = nameList(entry.Tables, 100)
        out.counts = { functions = count(entry.Functions), events = count(entry.Events), tables = count(entry.Tables) }
    end
    return out
end

function presets.doc(cmd)
    local D = documentation()
    if not D then return { ok = false, error = "this client does not ship Blizzard's API documentation" } end
    docIndex = docIndex or buildDocIndex(D)
    local found, missing = { n = 0 }, { n = 0 }
    local names = type(cmd.names) == "table" and cmd.names or {}
    for i = 1, math.min(#names, 30) do
        local wanted = tostring(names[i])
        local item = docIndex.byName[wanted:lower()] or docIndex.byName[wanted:lower():gsub("^enum%.", "")]
        if item then
            found.n = found.n + 1
            found[found.n] = docEntry(item)
        else
            missing.n = missing.n + 1
            missing[missing.n] = B.text(wanted, 120)
        end
    end
    local matches, matchTotal
    if type(cmd.search) == "string" and cmd.search ~= "" then
        local needle = cmd.search:lower()
        matches, matchTotal = { n = 0 }, 0
        for _, item in ipairs(docIndex.all) do
            if item.name:lower():find(needle, 1, true) then
                matchTotal = matchTotal + 1
                if matches.n < 80 then
                    matches.n = matches.n + 1
                    matches[matches.n] = item.kind .. " " .. B.text(item.name, 160)
                end
            end
        end
    end
    return { ok = true, found = found, missing = missing, matches = matches, matchTotal = matchTotal, size = #docIndex.all }
end

function I.run(cmd)
    local preset = presets[cmd.what]
    if not preset then return { ok = false, error = "unknown question: " .. B.text(cmd.what, 40) } end
    return preset(cmd)
end
