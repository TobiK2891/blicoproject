import { Router, Route } from "@solidjs/router";
import { I18nProvider } from "./i18n";
import { MainMenu } from "./routes/MainMenu";
import { Settings } from "./routes/Settings";
import { MapEditor } from "./routes/MapEditor";
import { Match } from "./routes/Match";
import { Placeholder } from "./components/Placeholder";
import "./styles/editor.css";
import "./styles/match.css";

/**
 * Routes. `I18nProvider` wraps the `Router` rather than sitting inside it, so
 * `t()` also works in the not-found fallback.
 *
 * `/match/sandbox` is the local harness: no server, no lobby, one synthetic player.
 * The networked `/match/:code` arrives with the server stage; the lobby and
 * saved-game entries land on an honest placeholder until then.
 */
export function App() {
  return (
    <I18nProvider>
      <Router>
        <Route path="/" component={MainMenu} />
        <Route path="/settings" component={Settings} />
        <Route path="/new" component={() => <Placeholder titleKey="menu.newGame" />} />
        <Route path="/join" component={() => <Placeholder titleKey="menu.join" />} />
        <Route path="/my-games" component={() => <Placeholder titleKey="menu.myGames" />} />
        <Route path="/editor" component={MapEditor} />
        <Route path="/match/sandbox" component={Match} />
        <Route path="*" component={() => <Placeholder titleKey="common.notFound" />} />
      </Router>
    </I18nProvider>
  );
}
