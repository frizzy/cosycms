// The sections of Settings. The side menu lists them while Settings is open; everyone sees their own apps and the look, the rest is the owner's.
export const settingsTabs = (owner: boolean, setup = false) => [
  ...(owner && setup ? [{ id: "setup", label: "Setup" }] : []),
  { id: "profile", label: "Profile" },
  ...(owner ? [{ id: "publishing", label: "Publishing" }, { id: "signin", label: "Sign-in" }, { id: "people", label: "People" }, { id: "notifications", label: "Notifications" }, { id: "languages", label: "Languages" }, { id: "models", label: "Language models" }, { id: "actions", label: "Template actions" }, { id: "history", label: "History" }, { id: "search", label: "Search" }, { id: "content-api", label: "Content API" }, { id: "webhooks", label: "Webhooks" }, { id: "backups", label: "Backups" }, { id: "transfer", label: "Import / export" }] : []),
  { id: "apps", label: "Connected apps" },
  { id: "appearance", label: "Appearance" },
];
