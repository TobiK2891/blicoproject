import { Router, Route } from "@solidjs/router";
import { I18nProvider } from "./i18n";
import { MainMenu } from "./routes/MainMenu";
import { Settings } from "./routes/Settings";
import { MapEditor } from "./routes/MapEditor";
import { Match } from "./routes/Match";
import { Lobby } from "./routes/Lobby";
import { MyGames } from "./routes/MyGames";
import { Placeholder } from "./components/Placeholder";
import "./styles/controls.css";
import "./styles/editor.css";
import "./styles/match.css";
import "./styles/lobby.css";

/**
 * Routes. `I18nProvider` wraps the `Router` rather than sitting inside it, so
 * `t()` also works in the not-found fallback.
 *
 * `/match/sandbox` is the local harness: no server, no lobby, one synthetic player.
 * `/match/:code` joins a real match — the same component, handed a different setup.
 */
export function App() {
  return (
    <I18nProvider>
      <Router>
        <Route path="/" component={MainMenu} />
        <Route path="/settings" component={Settings} />
        {/* One route for hosting and joining: both are the same screen with a different half filled
            in, and splitting them would duplicate the map picker and the download gate. */}
        <Route path="/new" component={Lobby} />
        <Route path="/join" component={Lobby} />
        <Route path="/lobby/:code" component={Lobby} />
        <Route path="/my-games" component={MyGames} />
        <Route path="/editor" component={MapEditor} />
        <Route path="/match/:code" component={Match} />
        <Route path="*" component={() => <Placeholder titleKey="common.notFound" />} />
      </Router>
    </I18nProvider>
  );
}
