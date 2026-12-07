// A first check on Lua that is about to be run in the game: does it name an API that acts on
// other players, on the character's belongings, or on settings?
//
// This is a guard rail, not a sandbox. It reads the text, so code that builds a function name
// at run time gets past it; the bridge then refuses the same names when the code looks them
// up (blockedNames below). What the two catch is a snippet that would send chat, mail, trades
// or invites, spend or delete things, or change settings, so that Claude stops and asks the
// player first. What neither can see is what a frame's own methods and scripts go on to do.

const RULES = [
  ['chat', 'sends chat, whispers, emotes or addon messages',
    ['SendChatMessage', 'SendAddonMessage', 'SendAddonMessageLogged', 'BNSendWhisper', 'BNSendGameData', 'DoEmote', 'C_Club.SendMessage', 'ChatEdit_SendText',
      'ChatEdit_OnEnterPressed', 'ChatEdit_ParseText',
      'C_ChatInfo.SendChatMessage', 'C_ChatInfo.SendAddonMessage', 'C_ChatInfo.SendAddonMessageLogged']],
  ['mail', 'sends, takes from or deletes mail',
    ['SendMail', 'TakeInboxItem', 'TakeInboxMoney', 'DeleteInboxItem', 'ReturnInboxItem', 'AutoLootMailItem']],
  ['trade', 'starts or changes a trade',
    ['InitiateTrade', 'AcceptTrade', 'AddTradeMoney', 'SetTradeMoney', 'ClickTradeButton', 'PickupTradeMoney']],
  ['guild', 'invites, removes, promotes or leaves a guild',
    ['GuildInvite', 'GuildUninvite', 'GuildPromote', 'GuildDemote', 'GuildLeave', 'GuildDisband', 'GuildSetLeader',
      'C_GuildInfo.Invite', 'C_GuildInfo.Uninvite', 'C_GuildInfo.Promote', 'C_GuildInfo.Demote', 'C_GuildInfo.Leave', 'C_GuildInfo.Disband']],
  ['group', 'invites to, removes from or leaves a group',
    ['InviteUnit', 'UninviteUnit', 'LeaveParty', 'AcceptGroup', 'DeclineGroup', 'ConvertToRaid', 'ConvertToParty', 'PromoteToLeader',
      'C_PartyInfo.InviteUnit', 'C_PartyInfo.UninviteUnit', 'C_PartyInfo.LeaveParty', 'C_PartyInfo.ConvertToRaid', 'C_LFGList.ApplyToGroup',
      'C_LFGList.CreateListing']],
  ['auction', 'posts, bids on, buys or cancels auctions',
    ['C_AuctionHouse.PostItem', 'C_AuctionHouse.PostCommodity', 'C_AuctionHouse.PlaceBid', 'C_AuctionHouse.StartCommoditiesPurchase',
      'C_AuctionHouse.ConfirmCommoditiesPurchase', 'C_AuctionHouse.CancelAuction', 'PostAuction', 'PlaceAuctionBid', 'CancelAuction']],
  ['items', 'uses, moves, sells, buys, equips or destroys items or money',
    ['DeleteCursorItem', 'PickupContainerItem', 'UseContainerItem', 'C_Container.PickupContainerItem', 'C_Container.UseContainerItem',
      'SellCursorItem', 'BuyMerchantItem', 'BuybackItem', 'RepairAllItems', 'EquipItemByName', 'C_Item.EquipItemByName', 'UseItemByName',
      'C_Item.UseItemByName', 'PickupPlayerMoney', 'DropCursorMoney', 'DepositGuildBankMoney', 'WithdrawGuildBankMoney',
      'C_Bank.DepositMoney', 'C_Bank.WithdrawMoney', 'PickupInventoryItem', 'C_TradeSkillUI.CraftRecipe', 'ConfirmLootRoll',
      'RollOnLoot', 'LootSlot']],
  ['gameplay', 'casts, targets, attacks, moves or runs a macro (gameplay automation; wow-copilot does not do this)',
    ['CastSpellByName', 'CastSpellByID', 'CastSpell', 'C_Spell.CastSpell', 'UseAction', 'RunMacro', 'RunMacroText', 'TargetUnit', 'TargetByName',
      'AttackTarget', 'StartAttack', 'AssistUnit', 'FollowUnit', 'MoveForwardStart', 'MoveBackwardStart', 'JumpOrAscendStart', 'TurnLeftStart',
      'TurnRightStart', 'StrafeLeftStart', 'StrafeRightStart', 'ToggleAutoRun', 'InteractUnit', 'C_Macro.RunMacroText', 'SelectGossipOption',
      'C_GossipInfo.SelectOption', 'AcceptQuest', 'CompleteQuest', 'GetQuestReward', 'TakeTaxiNode', 'AcceptBattlefieldPort', 'AcceptDuel',
      'StartDuel']],
  ['social', 'changes friends, ignores or reports',
    ['C_FriendList.AddFriend', 'C_FriendList.RemoveFriend', 'C_FriendList.AddIgnore', 'C_FriendList.AddOrDelIgnore', 'AddFriend', 'RemoveFriend',
      'AddIgnore', 'BNSendFriendInvite', 'BNRemoveFriend', 'C_ReportSystem.', 'ReportPlayer']],
  ['bindings', 'changes key bindings',
    ['SetBinding', 'SetBindingClick', 'SetBindingSpell', 'SetBindingItem', 'SetBindingMacro', 'SaveBindings', 'LoadBindings',
      'SetOverrideBinding', 'SetOverrideBindingClick']],
  ['macros', 'creates, edits or deletes macros',
    ['CreateMacro', 'EditMacro', 'DeleteMacro', 'C_Macro.']],
  ['settings', 'changes game settings or addon enable states',
    ['SetCVar', 'C_CVar.SetCVar', 'C_CVar.RegisterCVar', 'ConsoleExec', 'C_AddOns.EnableAddOn', 'C_AddOns.DisableAddOn',
      'C_AddOns.DisableAllAddOns', 'C_AddOns.EnableAllAddOns', 'EnableAddOn', 'DisableAddOn', 'C_EditMode.SaveLayouts', 'C_EditMode.SetActiveLayout', 'RestartGx']],
  ['dynamic', 'runs code that is put together while it runs, which this check cannot read',
    ['loadstring', 'loadstring_untainted', 'RunScript', 'getfenv', 'setfenv', 'getglobal', 'setglobal', 'securecall', 'forceinsecure']],
  ['slash', 'runs a slash command, which can do most of the above',
    ['SlashCmdList', 'hash_SlashCmdList']],
  ['session', 'reloads, logs out or quits (use wow_reload to ask the player for a reload)',
    ['ReloadUI', 'C_UI.Reload', 'UIReload', 'Logout', 'Quit', 'ForceQuit', 'ForceLogout', 'CancelLogout']],
];

// Things that are a way of writing, not a name. Only the text check can see these: the bridge's
// guard looks at global names, and a method of a frame is not one.
const PATTERNS = [
  ['clicks', 'clicks a button as the player would, which can confirm whatever that button confirms', 'Click()', /[:.]\s*Click\s*\(/],
];

/** Matches the name as a whole identifier, also when written with `:` or reached through _G. */
function mentions(code, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (name.endsWith('.')) return new RegExp(`(^|[^A-Za-z0-9_])${escaped}`).test(code);
  if (new RegExp(`(^|[^A-Za-z0-9_.:])${escaped}(?![A-Za-z0-9_])`).test(code)) return true;
  // _G["Name"], _G.Name and "Name" as a string are how a snippet would reach it indirectly.
  const last = name.split('.').pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`["']${last}["']`).test(code) || new RegExp(`_G\\.${last}(?![A-Za-z0-9_])`).test(code);
}

// Never run through eval, whatever the player says: playing for them, and code the check cannot read.
const NEVER = new Set(['gameplay', 'dynamic']);

/**
 * The same names in the shape the bridge wants, for its own guard at run time: plain globals,
 * members of a namespace, and whole namespaces. With the player's agreement to a side effect
 * only the never-allowed categories stay blocked.
 */
export function blockedNames(confirmed) {
  const out = { globals: [], members: {}, namespaces: [] };
  for (const [category, , names] of RULES) {
    if (confirmed && !NEVER.has(category)) continue;
    for (const name of names) {
      if (name.endsWith('.')) out.namespaces.push(name.slice(0, -1));
      else if (name.includes('.')) {
        const [space, member] = name.split('.');
        (out.members[space] ||= []).push(member);
      } else out.globals.push(name);
    }
  }
  return out;
}

/** Lua comments and string contents are left in: a name inside a string is still a way to call it. */
export function checkSideEffects(code) {
  const found = [];
  for (const [category, what, names] of RULES) {
    const hits = names.filter((name) => mentions(code, name));
    if (hits.length > 0) found.push({ category, what, names: hits });
  }
  for (const [category, what, label, pattern] of PATTERNS) {
    if (pattern.test(code)) found.push({ category, what, names: [label] });
  }
  return found;
}
