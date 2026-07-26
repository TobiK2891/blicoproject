import { Router, Route } from "@solidjs/router";
import { I18nProvider } from "./i18n";
import { MainMenu } from "./routes/MainMenu";
import { Settings } from "./routes/Settings";
import { MapEditor } from "./routes/MapEditor";
import { Placeholder } from "./components/Placeholder";
import "./styles/editor.css";

/**
 * Routes. `I18nProvider` wraps the `Router` rather than sitting inside it, so
 * `t()` also works in the not-found fallback.
 *
 * The lobby, match and saved-game routes arrive with the multiplayer stage; until
 * then their menu entries land on an honest placeholder.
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
        <Route path="*" component={() => <Placeholder titleKey="common.notFound" />} />
      </Router>
    </I18nProvider>
  );
}
