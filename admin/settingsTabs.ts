// The sections of Settings. The side menu lists them in groups while Settings is open; everyone sees their own apps and the look, the rest is the owner's.
export type SettingsTab = { id: string; label: string; group: string; desc: string };

export const settingsTabs = (owner: boolean, setup = false): SettingsTab[] => [
  ...(owner && setup ? [{ id: "setup", label: "Setup", group: "Start", desc: "The steps left to get the site up and running." }] : []),
  { id: "profile", label: "Profile", group: "You", desc: "Your name, email and picture." },
  { id: "security", label: "Security", group: "You", desc: "Two-factor sign-in: a code from your app beside your password." },
  ...(owner ? [
    { id: "publishing", label: "Publishing", group: "Publishing", desc: "Where your live site gets its content, and how." },
    { id: "preview", label: "Preview", group: "Publishing", desc: "Upload a sandboxed preview bundle or configure an external /preview page." },
    { id: "languages", label: "Languages", group: "Publishing", desc: "Turn languages on and choose the default." },
    { id: "content-api", label: "Content API", group: "Publishing", desc: "Read-only tokens and public keys for pulling published content into a site." },
    { id: "webhooks", label: "Webhooks", group: "Publishing", desc: "Send a message to another service when content changes." },
  ] : []),
  { id: "apps", label: "Connected apps", group: "Integrations", desc: "Apps you have approved to work on your content through MCP or OAuth." },
  ...(owner ? [
    { id: "models", label: "Language models", group: "Integrations", desc: "Connect AI providers and choose which model does which job." },
    { id: "actions", label: "Template actions", group: "Integrations", desc: "Fill a field from the other fields with a template, without a language model." },
  ] : []),
  ...(owner ? [
    { id: "signin", label: "Sign-in", group: "Site", desc: "Let people sign in with GitHub or Google." },
    { id: "people", label: "People", group: "Site", desc: "Invite people and choose who is an owner or a member." },
    { id: "notifications", label: "Notifications", group: "Site", desc: "Whether a passing site build also shows in Notifications; failures always do." },
    { id: "history", label: "History", group: "Site", desc: "How many versions to keep and how long deleted entries stay in Trash." },
    { id: "search", label: "Search", group: "Site", desc: "Check the search index and rebuild it if results look stale." },
    { id: "backups", label: "Backups", group: "Site", desc: "Check the nightly backup and choose a copy off the server." },
    { id: "transfer", label: "Import / export", group: "Site", desc: "Download collections and entries as a file, or add what's missing from one." },
  ] : []),
];

// The same tabs in their groups, in the order they first appear.
export const settingsGroups = (tabs: SettingsTab[]) => {
  const groups: { name: string; tabs: SettingsTab[] }[] = [];
  for (const t of tabs) {
    const g = groups.find((x) => x.name === t.group);
    if (g) g.tabs.push(t); else groups.push({ name: t.group, tabs: [t] });
  }
  return groups;
};

// Where Settings opens with no section in the address: Setup while it is shown, otherwise the first tab.
export const settingsHome = (tabs: SettingsTab[]) => (tabs.find((t) => t.id === "setup") ?? tabs[0]).id;
