import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

export default definePluginEntry({
  id: "testkit-hello",
  name: "Testkit Hello",
  description: "Smallest possible OpenClaw plugin, used to test openclaw-plugin-testkit.",
  register() {},
});
