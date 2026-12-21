import { Server } from "@hocuspocus/server";

const server = new Server({ port: Number(process.env.PORT) || 1234 });
server.listen();