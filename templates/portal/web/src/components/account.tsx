import type { Session } from '@/api/gen';
import { setNotify, useNotifySettings } from '@/lib/notify';
import { roleLine } from '@/lib/roles';
import { THEME_CHOICES, useTheme, type ThemeChoice } from '@/lib/theme';
import { t } from '@/text';
import { Avatar, initials } from './people';
import { useShortcutSettings } from './shortcuts';
import { useSignOut, useSignOutState } from './sign-out';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

/**
 * Browser notifications for new items with me: the only place that asks
 * the browser for them (plan 3.6). Absent where the browser has none.
 */
function NotifyItems() {
  const notify = useNotifySettings();
  if (!notify.supported) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{t('notify.title')}</DropdownMenuLabel>
      <DropdownMenuCheckboxItem
        checked={notify.on}
        disabled={notify.blocked}
        onCheckedChange={(on) => void setNotify(on === true)}
        aria-describedby="lf-notify-hint"
      >
        {notify.blocked ? t('notify.blocked') : t('notify.browser')}
      </DropdownMenuCheckboxItem>
      <p id="lf-notify-hint" className="m-0 px-2.5 pb-1.5 pl-[34px] text-xs text-muted-foreground">
        {t('notify.hint')}
      </p>
    </>
  );
}

/** Abmelden, the menu's last item: sign-out.tsx does the rest. */
function SignOut() {
  const signOut = useSignOut();
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => void signOut()} className="min-h-11 pl-[34px]">
        {t('account.signOut')}
      </DropdownMenuItem>
    </>
  );
}

/** The signed-in person: name, login, organisation and roles; the theme, the shortcuts, the notifications and the sign-out. */
export function AccountMenu({ session }: { session: Session }) {
  const [theme, setTheme] = useTheme();
  const shortcuts = useShortcutSettings();
  const signingOut = useSignOutState().running;
  const { user } = session;
  const actor = { ...user, kind: 'human' as const };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        // The name holds the initials the button shows (WCAG 2.5.3 Label in Name).
        aria-label={t('account.label', user.name, initials(user.name))}
        title={`${user.name} · ${roleLine(session)}`}
        className="ml-1.5 flex size-10 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 hover:bg-muted data-[state=open]:bg-accent"
      >
        <Avatar actor={actor} size="lg" />
      </DropdownMenuTrigger>
      {/* After Abmelden the focus is not the button's: the page leaves, or the status line takes it. */}
      <DropdownMenuContent align="end" className="w-72" onCloseAutoFocus={(event) => signingOut && event.preventDefault()}>
        <div className="flex items-center gap-2.5 px-2.5 pb-2 pt-1.5">
          <Avatar actor={actor} size="lg" />
          <div className="flex min-w-0 flex-col">
            <span className="text-xs font-semibold text-muted-foreground">{t('account.signedIn')}</span>
            <strong className="truncate text-sm font-[650]">{user.name}</strong>
            <span className="truncate text-xs text-muted-foreground">{user.loginName}</span>
          </div>
        </div>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 px-2.5 pb-2 text-xs">
          <dt className="text-muted-foreground">{t('account.organisation')}</dt>
          <dd className="m-0 font-semibold">{session.organisation.name}</dd>
          <dt className="text-muted-foreground">{t('account.role')}</dt>
          <dd className="m-0 font-semibold">{roleLine(session)}</dd>
        </dl>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('account.appearance')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as ThemeChoice)}>
          {THEME_CHOICES.map((choice) => (
            <DropdownMenuRadioItem key={choice} value={choice} className="min-h-10">
              {t(`account.theme.${choice}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('account.keyboard')}</DropdownMenuLabel>
        <DropdownMenuCheckboxItem checked={shortcuts.enabled} onCheckedChange={(on) => shortcuts.setEnabled(on === true)}>
          {t('account.singleKeys')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuItem onSelect={shortcuts.openHelp} className="min-h-11 pl-[34px]">
          {t('account.allKeys')}
          <kbd className="key-cap ml-auto" aria-hidden="true">
            ?
          </kbd>
        </DropdownMenuItem>
        <NotifyItems />
        <SignOut />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
