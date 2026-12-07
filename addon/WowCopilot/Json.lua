-- Minimal JSON encoder for the bridge (encoding only). The client has its own in
-- C_EncodingUtil, but this one also runs in plain Lua 5.1, where the tests are.
local Json = {}
WowCopilotJson = Json

-- Stands for JSON null inside tables, where a Lua nil would vanish.
Json.null = {}

local ESCAPES = {
    ['"'] = '\\"', ["\\"] = "\\\\", ["\b"] = "\\b", ["\f"] = "\\f",
    ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t",
}

local function escapeChar(c)
    return ESCAPES[c] or string.format("\\u%04x", c:byte())
end

local function encodeString(s)
    return '"' .. s:gsub('[%c"\\]', escapeChar) .. '"'
end

local function encodeNumber(v)
    if v ~= v or v == math.huge or v == -math.huge then return "null" end
    if v == math.floor(v) then
        -- "%d" goes through a 32-bit long on some Windows builds of Lua 5.1.
        if v > -2147483648 and v < 2147483648 then return string.format("%d", v) end
        if v > -9007199254740992 and v < 9007199254740992 then return string.format("%.0f", v) end
    end
    return string.format("%.14g", v)
end

local encode

-- A table is an array when it has a numeric field n (its length, holes allowed)
-- or when all of its keys are 1..#t. Anything else is an object.
local function encodeTable(t, depth)
    if depth > 16 then return '"<too deep>"' end
    local n = rawget(t, "n")
    local isArray = type(n) == "number"
    if not isArray then
        local count = 0
        for _ in pairs(t) do count = count + 1 end
        isArray = count > 0 and count == #t
    end
    local out = {}
    if isArray then
        local len = type(n) == "number" and n or #t
        for i = 1, len do out[i] = encode(t[i], depth + 1) end
        return "[" .. table.concat(out, ",") .. "]"
    end
    local keys, byKey = {}, {}
    for k, v in pairs(t) do
        local name = tostring(k)
        if byKey[name] == nil then keys[#keys + 1] = name end
        byKey[name] = v
    end
    table.sort(keys)
    for i, name in ipairs(keys) do
        out[i] = encodeString(name) .. ":" .. encode(byKey[name], depth + 1)
    end
    return "{" .. table.concat(out, ",") .. "}"
end

encode = function(v, depth)
    local kind = type(v)
    if v == nil or v == Json.null then return "null" end
    if kind == "boolean" then return v and "true" or "false" end
    if kind == "number" then return encodeNumber(v) end
    if kind == "string" then return encodeString(v) end
    if kind == "table" then return encodeTable(v, depth or 0) end
    return encodeString("<" .. kind .. ">")
end

function Json.encode(v)
    return encode(v, 0)
end
