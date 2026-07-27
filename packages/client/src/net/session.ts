/**
 * The client's connection to the server, as Solid signals.
 *
 * One of these per tab, created on demand and kept across route changes: a lobby that closed its
 * socket on navigation would lose its seat, and reconnecting would land the player in a match they
 * were already in. The routes read signals; nothing outside this file touches the `Link`.
 *
 * ## The three-depth version gate
 *
 * A single version number cannot express what the client needs to do. `transport` mismatch closes the
 * socket — the frames are not mutually parseable, so there is nothing else to say. `sim` and
 * `mapFormat` leave it OPEN and only gate what they must, so a stale client renders a real
 * "update needed" screen with its own games list rather than a dead socket it cannot explain.
 */

import { createSignal, type Accessor } from "solid-js";
import {
  type LinkState,
  Link,
} from "./socket";
import { deviceId } from "../game/deviceId";
import {
  checkVersions,
  MAP_FORMAT_VERSION,
  SIM_VERSION,
  TRANSPORT_VERSION,
  type C2S,
  type LobbyListEntry,
  type LobbySnapshot,
  type MyGameEntry,
  type S2C,
} from "@blico/shared";

export type Incompatibility = { field: "transport" | "sim" | "mapFormat"; server: number };

export interface Session {
  readonly link: Accessor<LinkState>;
  readonly connId: Accessor<string | null>;
  readonly incompatible: Accessor<Incompatibility | null>;
  readonly lobby: Accessor<LobbySnapshot | null>;
  readonly lobbyList: Accessor<LobbyListEntry[]>;
  readonly myGames: Accessor<MyGameEntry[]>;
  readonly error: Accessor<{ code: string; detail: string } | null>;
  /** Chat and event lines, newest last, bounded. */
  readonly chat: Accessor<{ slot: number; name: string; text: string }[]>;
  send: (message: C2S) => void;
  /** Subscribe to raw frames. Returns an unsubscribe. Used by the match route. */
  on: (handler: (message: S2C) => void) => () => void;
  clearError: () => void;
  setName: (name: string) => void;
  name: Accessor<string>;
  close: () => void;
}

const NAME_KEY = "blico-player-name";
const MAX_CHAT_LINES = 64;

function storedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

function createSession(): Session {
  const [link, setLink] = createSignal<LinkState>("closed");
  const [connId, setConnId] = createSignal<string | null>(null);
  const [incompatible, setIncompatible] = createSignal<Incompatibility | null>(null);
  const [lobby, setLobby] = createSignal<LobbySnapshot | null>(null);
  const [lobbyList, setLobbyList] = createSignal<LobbyListEntry[]>([]);
  const [myGames, setMyGames] = createSignal<MyGameEntry[]>([]);
  const [error, setError] = createSignal<{ code: string; detail: string } | null>(null);
  const [chat, setChat] = createSignal<{ slot: number; name: string; text: string }[]>([]);
  const [name, setNameSignal] = createSignal(storedName());

  const listeners = new Set<(message: S2C) => void>();

  const handle = (message: S2C): void => {
    switch (message.t) {
      case "welcome": {
        setConnId(message.connId);
        // `welcome` carries the server's three numbers, so the sim and mapFormat depths are decided
        // here. Only `transport` gets its own message, because that one closes the socket and the
        // client would never receive a `welcome` to compare.
        const problem = checkVersions(
          { transport: message.transport, sim: message.sim, mapFormat: message.mapFormat },
          { transport: TRANSPORT_VERSION, sim: SIM_VERSION, mapFormat: MAP_FORMAT_VERSION },
        );
        setIncompatible(
          problem ? { field: problem.field, server: problem.server[problem.field] } : null,
        );
        break;
      }
      case "incompatible":
        setIncompatible({ field: message.field, server: message.server[message.field] });
        break;
      case "lobbyCreated":
      case "lobbyState":
        setLobby(message.snapshot);
        break;
      case "lobbyList":
        setLobbyList(message.lobbies);
        break;
      case "lobbyClosed":
        setLobby(null);
        setError({ code: `lobby.${message.reason}`, detail: "" });
        break;
      case "joinError":
        setError({ code: `join.${message.reason}`, detail: "" });
        break;
      case "myGames":
        setMyGames(message.games);
        break;
      case "chat":
        setChat((lines) =>
          [...lines, { slot: message.slot, name: message.name, text: message.text }].slice(
            -MAX_CHAT_LINES,
          ),
        );
        break;
      case "error":
        setError({ code: message.code, detail: message.message });
        break;
      case "gameStarting":
        // The lobby is over. Cleared here rather than in the match route, so a player who navigates
        // back to the lobby list does not see a lobby that no longer exists.
        setLobby(null);
        break;
      default:
        break;
    }
    // Every frame also goes to subscribers. The match route needs `tickCommands` and friends, and
    // routing those through signals would allocate an array per tick.
    for (const listener of listeners) listener(message);
  };

  const instance = new Link({
    onMessage: handle,
    onState: (state) => {
      setLink(state);
      if (state === "open") {
        // Say hello on every open, including a reconnect: the server treats an ungreeted connection as
        // unauthenticated and answers nothing else.
        instance.send({
          t: "hello",
          transport: TRANSPORT_VERSION,
          sim: SIM_VERSION,
          mapFormat: MAP_FORMAT_VERSION,
          name: name() || "Player",
          deviceId: deviceId(),
        });
      }
      if (state === "closed") setConnId(null);
    },
  });
  instance.connect();

  return {
    link,
    connId,
    incompatible,
    lobby,
    lobbyList,
    myGames,
    error,
    chat,
    name,
    send: (message) => instance.send(message),
    on: (handler) => {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
    clearError: () => setError(null),
    setName: (value) => {
      setNameSignal(value);
      try {
        localStorage.setItem(NAME_KEY, value);
      } catch {
        // Storage blocked; the name lasts for this session.
      }
    },
    close: () => instance.close(),
  };
}

let singleton: Session | null = null;

/**
 * The tab's session, created on first use.
 *
 * A module-level singleton rather than a Solid context: the socket has to outlive any component tree,
 * and a context provider would tie its lifetime to whatever route mounted it.
 */
export function useSession(): Session {
  singleton ??= createSession();
  return singleton;
}
