import { Show } from "solid-js";

export interface MenuButtonProps {
  title: string;
  subtitle?: string;
  onClick: () => void;
  disabled?: boolean;
}

export function MenuButton(props: MenuButtonProps) {
  return (
    <button
      type="button"
      class="menu-button"
      disabled={props.disabled}
      onClick={() => props.onClick()}
    >
      <span class="menu-button-title">{props.title}</span>
      <Show when={props.subtitle}>
        <span class="menu-button-subtitle">{props.subtitle}</span>
      </Show>
    </button>
  );
}
