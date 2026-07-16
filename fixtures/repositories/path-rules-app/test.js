import { profileName } from "./src/features/profile.js";

if (profileName({ name: "agent" }) !== "agent") {
  process.exit(1);
}
