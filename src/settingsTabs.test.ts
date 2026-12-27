import { test } from "node:test";
import assert from "node:assert/strict";
import { settingsGroups, settingsHome, settingsTabs } from "../admin/settingsTabs.ts";

test("settings tabs are grouped, described and open at Setup while it is shown", () => {
  const owner = settingsTabs(true, true);
  assert.deepEqual(settingsGroups(owner).map((g) => g.name), ["Start", "You", "Publishing", "Integrations", "Site"]);
  assert.ok(owner.every((t) => t.desc.length > 0));
  assert.equal(settingsHome(owner), "setup");
  assert.equal(settingsHome(settingsTabs(true, false)), "profile");
  assert.deepEqual(settingsGroups(settingsTabs(false)).map((g) => [g.name, g.tabs.map((t) => t.id)]), [
    ["You", ["profile", "security", "appearance"]],
    ["Integrations", ["apps"]],
  ]);
});
