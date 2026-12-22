import { expect, it } from "vite-plus/test";

import { formatAppDisplayName } from "./branding.logic";

it.each([
  ["Beta", "JTao Code"],
  ["beta", "JTao Code"],
  ["Latest", "JTao Code"],
  ["Dev", "JTao Code (Dev)"],
  ["Nightly", "JTao Code (Nightly)"],
])("formats the %s app title", (stageLabel, expected) => {
  expect(formatAppDisplayName({ baseName: "JTao Code", stageLabel })).toBe(expected);
});
