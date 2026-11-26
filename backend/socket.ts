import { Server, ServerOptions, Socket } from "socket.io";
import { ServerType } from "@hono/node-server";
import { devOriginList, isDev } from "./util.ts";

export function socketIO(httpServer: ServerType) {
    const config: Partial<ServerOptions> = {};

    if (isDev()) {
        config["cors"] = {
            origin: devOriginList,
            credentials: true,
            methods: ["GET", "POST"],
        };
    }

    config.cookie = true;
    const io = new Server(httpServer, config);

    const tabPlayerList: Record<string, Socket> = {};
    const controllerList: Record<string, Socket> = {};

    io.on("connection", (socket) => {
        const clientType = socket.handshake.query.clientType;

        // Login is disabled in this build: every connection is treated as the
        // single implicit local user, so no session lookup is required.
        if (clientType === "tabPlayer") {
            tabPlayerList[socket.id] = socket;
        } else if (clientType === "controller") {
            controllerList[socket.id] = socket;
            console.log("Controller connected. Total:", Object.keys(controllerList).length);
        }

        // Play
        socket.on("play", () => {
            for (const id in tabPlayerList) {
                tabPlayerList[id].emit("play");
            }
        });

        // Pause
        socket.on("pause", () => {
            for (const id in tabPlayerList) {
                tabPlayerList[id].emit("pause");
            }
        });

        // Seek
        socket.on("seek", (position: number) => {
            for (const id in tabPlayerList) {
                tabPlayerList[id].emit("seek", position);
            }
        });

        // Set to No Audio
        socket.on("no-audio", () => {
            for (const id in tabPlayerList) {
                tabPlayerList[id].emit("no-audio");
            }
        });

        socket.on("disconnect", (reason) => {
            if (clientType === "tabPlayer") {
                delete tabPlayerList[socket.id];
            } else if (clientType === "controller") {
                delete controllerList[socket.id];
                console.log("Controller disconnected. Total:", Object.keys(controllerList).length);
            }
        });
    });

    return io;
}
