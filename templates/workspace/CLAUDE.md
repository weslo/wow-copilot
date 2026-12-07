# {{TITLE}}

A World of Warcraft: Forever addon, built by talking to Claude Code with the wow-copilot
plugin. The addon is the `{{ADDON}}/` folder, which is linked into the game's AddOns folder.

Use the plugin's `build` skill for how to build and test here. The rules below are the ones
specific to this repository.

## Layout

| Path | What it is |
|---|---|
| `{{ADDON}}/{{ADDON}}.toc` | The addon's manifest. The module list in it is written by `wow_apply`. |
| `{{ADDON}}/Runtime.lua` | The module runtime. Change it only when a module needs something it cannot do. |
| `{{ADDON}}/modules/` | One file per feature. This is where the work goes. |
| `wow-copilot.json` | Tells the plugin which folder is the addon. |

## Rules

- **One feature, one module.** A new request becomes a new file in `{{ADDON}}/modules/`, named
  for what it does (`Clock.lua`). A change to an existing feature edits that feature's file.
- **Create things through the module.** Use `self:Frame`, `self:On`, `self:Every`, `self:After`
  and `self:Hook` inside `OnEnable`, so the runtime can take the feature down again. Build
  everything in `OnEnable`; the runtime removes it on disable, so `OnDisable` is rarely needed.
- **Saved settings** go in `self.db`, a table the game saves per module.
- **The addon must work without wow-copilot.** Never call the bridge (`WowCopilot`) from a
  module.
- **Apply with `wow_apply`**, then read what it reports. Do not ask the player to type
  `/reload`; the tool shows them a button.
- **Commit after each change the player accepts**, so every step can be undone.

## A module

```lua
local ADDON, ns = ...
local M = ns.NewModule("Clock")

function M:OnEnable()
    local frame = self:Frame("Frame", nil, UIParent)
    frame:SetSize(80, 20)
    frame:SetPoint("TOP", Minimap, "BOTTOM", 0, -6)
    local text = frame:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    text:SetAllPoints()
    local function update() text:SetText(date("%H:%M")) end
    update()
    self:Every(1, update)
end
```
