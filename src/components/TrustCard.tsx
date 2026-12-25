/** One plain summary of how far a result can be trusted. */

import { CircleAlert, CircleCheck, CircleHelp, CircleX, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { CheckStatus, Verdict } from '@/lib/verdict';
import { cn } from '@/lib/utils';

const LOOK: Record<CheckStatus, { icon: LucideIcon; tone: string; label: string }> = {
  good: { icon: CircleCheck, tone: 'text-up', label: 'Good' },
  mixed: { icon: CircleAlert, tone: 'text-warn', label: 'Mixed' },
  bad: { icon: CircleX, tone: 'text-down', label: 'Weak' },
  unknown: { icon: CircleHelp, tone: 'text-muted-foreground', label: 'Open' },
};

export default function TrustCard({ verdict, children }: { verdict: Verdict; children?: ReactNode }): JSX.Element {
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className={cn('text-base', LOOK[verdict.status].tone)}>{verdict.title}</CardTitle>
        <CardDescription>Three checks on whether this could be luck.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="space-y-3">
          {verdict.checks.map((check) => {
            const { icon: Icon, tone, label } = LOOK[check.status];
            return (
              <li key={check.title} className="flex gap-2.5 text-sm">
                <Icon className={cn('mt-0.5 size-4 shrink-0', tone)} aria-hidden="true" />
                <div>
                  <div className="font-medium text-foreground">
                    {check.title}: <span className={tone}>{label.toLowerCase()}</span>
                  </div>
                  <p className="text-secondary-foreground">{check.text}</p>
                </div>
              </li>
            );
          })}
        </ul>
        {children}
      </CardContent>
    </Card>
  );
}
