import { completionProtocol } from "../src/completion/shell.js";

// Tests run `completion complete` the way a script of this version does. The
// shell tests take it out to check that the scripts set it themselves.
process.env.SHELL_COMPLETION_PROTOCOL = String(completionProtocol);
