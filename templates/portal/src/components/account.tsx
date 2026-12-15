import { useSession } from '@/data/source';
import { roleLine } from '@/lib/roles';
import { THEME_CHOICES, useTheme, type ThemeChoice } from '@/lib/theme';
import { Avatar } from './people';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

/** Sample accounts to look at the console with other roles; only the mock offers them. */
export interface DemoAccounts {
  readonly current: string;
  readonly options: readonly { readonly id: string; readonly name: string; readonly roles: string }[];
  readonly switchTo: (id: string) => void;
}

/** The signed-in person: name, login, organization and roles, the theme, and in the mock other accounts. */
export function AccountMenu({ demo, signOut }: { demo?: DemoAccounts | undefined; signOut?: (() => void) | undefined }) {
  const session = useSession();
  const [theme, setTheme] = useTheme();
  if (session === undefined) return null;
  const { user } = session;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Konto: ${user.name}`}
        title={`${user.name} · ${roleLine(session)}`}
        className="ml-1.5 flex size-10 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 hover:bg-muted data-[state=open]:bg-accent"
      >
        <Avatar actor={user} size="lg" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <div className="flex items-center gap-2.5 px-2.5 pb-2 pt-1.5">
          <Avatar actor={user} size="lg" />
          <div className="flex min-w-0 flex-col">
            <span className="text-xs font-semibold text-muted-foreground">Angemeldet als</span>
            <strong className="truncate text-sm font-[650]">{user.name}</strong>
            <span className="truncate text-xs text-muted-foreground">{session.loginName}</span>
          </div>
        </div>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 px-2.5 pb-2 text-xs">
          <dt className="text-muted-foreground">Organisation</dt>
          <dd className="m-0 font-semibold">{session.organization.name}</dd>
          <dt className="text-muted-foreground">Rolle</dt>
          <dd className="m-0 font-semibold">{roleLine(session)}</dd>
        </dl>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Darstellung</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as ThemeChoice)}>
          {THEME_CHOICES.map((c) => (
            <DropdownMenuRadioItem key={c.id} value={c.id} className="min-h-10">
              {c.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {demo && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Beispiel: ansehen als</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={demo.current} onValueChange={demo.switchTo}>
              {demo.options.map((o) => (
                <DropdownMenuRadioItem key={o.id} value={o.id}>
                  <span className="flex-1">{o.name}</span>
                  <span className="text-xs text-muted-foreground">{o.roles}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        {signOut && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="min-h-10" onSelect={signOut}>
              Abmelden
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
