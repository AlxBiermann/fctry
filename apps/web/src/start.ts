import { createStart } from "@tanstack/react-start";

// The UI is a client app: the daemon serves the shell and the data comes from /api/rpc.
export const startInstance = createStart(() => ({ defaultSsr: false }));
