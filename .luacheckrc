-- luacheck parses with Lua 5.4 rules even under this std, so it does not flag
-- 5.2+ syntax such as "//" or "goto". tests/ runs the code in real Lua 5.1.
std = "lua51"
max_line_length = 140
-- The plugin's templates/ holds Lua with {{PLACEHOLDERS}}; tests/ holds stand-ins for the game client.
exclude_files = { ".venv/", "probe/results/", "node_modules/", "plugins/wow-copilot/templates/", "tests/", "workspace/" }

files["plugins/wow-copilot/addon/"] = {
    ignore = { "212/self" },
    globals = {
        "WowCopilot", "WowCopilotDB", "WowCopilotJson", "WowCopilotConfig", "WowCopilotSession",
        "WowCopilot_Receive", "SLASH_WOWCOPILOT1", "SLASH_WOWCOPILOT2", "SlashCmdList",
    },
    read_globals = {
        "C_AddOns", "C_CVar", "C_Log", "C_Timer", "C_UI", "CreateFrame", "GetBuildInfo", "GetCVar",
        "GetFramerate", "GetLocale", "GetTime", "InCombatLockdown", "LoadAddOn", "ReloadUI", "UIParent",
        "GetCVarDefault", "GetMouseFoci", "GetMouseFocus", "GetPhysicalScreenSize", "Screenshot", "SetCVar",
        "APIDocumentation", "APIDocumentation_LoadUI",
        "debuglocals", "debugprofilestop", "debugstack", "geterrorhandler", "issecretvalue",
        "seterrorhandler", "time",
    },
}

files["probe/addon/"] = {
    ignore = { "212/self" },
    globals = {
        "WowCopilotProbe", "WowCopilotProbeDB", "WowCopilotProbeJson", "WowCopilotProbeConfig",
        "WowCopilotProbe_Slot", "SLASH_WCPROBE1", "SlashCmdList",
    },
    read_globals = {
        "WowCopilotProbeLateA", "WowCopilotProbeLateB", "WowCopilotProbeEdit_A", "WowCopilotProbeEdit_B",
        "WowCopilotProbeEditLoD_A", "WowCopilotProbeEditLoD_B",
        "C_AddOns", "C_CVar", "C_EncodingUtil", "C_Log", "C_Timer", "C_UI", "C_UIFileAsset", "Enum",
        "AddonList", "CreateFrame", "GetBuildInfo", "GetCVar", "GetFramerate", "GetLocale",
        "GetPhysicalScreenSize", "GetScreenHeight", "GetScreenWidth", "GetTime", "InCombatLockdown",
        "PlaySoundFile", "ReloadUI", "Screenshot", "SetCVar", "StopSound", "UIParent", "UIReload",
        "LoadAddOn", "IsAddOnLoaded", "GetAddOnInfo", "GetAddOnMetadata", "GetNumAddOns",
        "debuglocals", "debugprofilestop", "debugstack", "geterrorhandler", "issecretvalue",
        "seterrorhandler", "time",
    },
}
