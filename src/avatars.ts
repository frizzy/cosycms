// Pixel avatars to pick from, drawn as 8 x 8 grids on a transparent background: "." is empty, "a" and "b" are the creature's colours, "#" is ink.
// a and b are for the dark theme; la and lb are darker ones for the light theme (the pale colours vanish on white).
export type Avatar = { id: string; label: string; a: string; b: string; la: string; lb: string; rows: string[] };
export const AVATARS: Avatar[] = [
  { id: "cat", label: "Cat", a: "#C46C71", b: "#EDF171", la: "#B5545B", lb: "#D9A400", rows: ["a......a", "aa....aa", "aaaaaaaa", "a#aaaa#a", "aaaaaaaa", "aaabbaaa", ".aaaaaa.", "........"] },
  { id: "ghost", label: "Ghost", a: "#75CEC8", b: "#EDF171", la: "#3FA79F", lb: "#D9A400", rows: ["..aaaa..", ".aaaaaa.", "aa#aa#aa", "aaaaaaaa", "aaabbaaa", "aaaaaaaa", "aa.aa.aa", "a..a..a."] },
  { id: "robot", label: "Robot", a: "#706DEB", b: "#EDF171", la: "#5855D6", lb: "#D9A400", rows: ["...b....", ".aaaaaa.", "aaaaaaaa", "a#aaaa#a", "aaaaaaaa", "a#bbbb#a", "aaaaaaaa", ".aaaaaa."] },
  { id: "mug", label: "Mug", a: "#8E3C97", b: "#EDF171", la: "#7A2D84", lb: "#C99700", rows: [".b.b....", "........", "aaaaaa..", "aaaaaaaa", "aaaaaa.a", "aaaaaaaa", "aaaaaa..", ".aaaa..."] },
  { id: "plant", label: "Plant", a: "#A9FF9F", b: "#C46C71", la: "#3FA34D", lb: "#B5545B", rows: ["...a.a..", "..aaa.a.", ".a.aa.a.", "...aa...", "..bbbb..", "..bbbb..", "...bb...", "..bbbb.."] },
  { id: "cloud", label: "Cloud", a: "#75CEC8", b: "#EDF171", la: "#3FA79F", lb: "#D9A400", rows: ["........", "...aa...", "..aaaa.a", ".aaaaaaa", "aaaaaaaa", "aa#aa#aa", ".aaaaaa.", "........"] },
  { id: "heart", label: "Heart", a: "#C46C71", b: "#EDF171", la: "#B5545B", lb: "#F6E27A", rows: ["........", ".aa..aa.", "aaaaaaaa", "aabaaaaa", "aaaaaaaa", ".aaaaaa.", "..aaaa..", "...aa..."] },
  { id: "star", label: "Star", a: "#EDF171", b: "#C46C71", la: "#DDA100", lb: "#B5545B", rows: ["...aa...", "...aa...", "aaaaaaaa", ".aaaaaa.", "..aaaa..", ".aaaaaa.", ".aa..aa.", "a......a"] },
];
export const AVATAR_IDS = AVATARS.map((a) => a.id);
