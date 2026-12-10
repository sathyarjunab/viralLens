'use client';

import { LIMITS, loginSchema, signupSchema } from '@docchat/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { Logo } from '@/components/logo';
import { Button, Field, Input } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

type Errors = Partial<Record<'email' | 'password' | 'form', string>>;

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const params = useSearchParams();
  const [errors, setErrors] = useState<Errors>({});
  const [loading, setLoading] = useState(false);
  const isSignup = mode === 'signup';

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const input = {
      email: String(form.get('email') ?? ''),
      password: String(form.get('password') ?? ''),
    };
    const parsed = (isSignup ? signupSchema : loginSchema).safeParse(input);
    if (!parsed.success) {
      const fe: Errors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as 'email' | 'password';
        fe[key] ??= issue.message;
      }
      setErrors(fe);
      return;
    }
    setErrors({});
    setLoading(true);
    try {
      if (isSignup) await api.signup(parsed.data.email, parsed.data.password);
      else await api.login(parsed.data.email, parsed.data.password);
      const next = params.get('next');
      router.replace(next && next.startsWith('/app') ? next : '/app');
      router.refresh();
    } catch (err) {
      if (err instanceof ApiError && err.details) {
        setErrors({ email: err.details.email?.[0], password: err.details.password?.[0] });
      } else {
        setErrors({ form: err instanceof Error ? err.message : 'Something went wrong' });
      }
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-full flex-col items-center justify-center px-4 py-12">
      <div className="mb-8">
        <Logo />
      </div>
      <div className="w-full max-w-sm rounded-2xl border border-border bg-surface p-7 shadow-sm">
        <h1 className="text-xl font-semibold">
          {isSignup ? 'Create your account' : 'Welcome back'}
        </h1>
        <p className="mt-1 text-sm text-muted">
          {isSignup ? 'Your documents stay private to your account.' : 'Log in to your documents.'}
        </p>
        <form onSubmit={onSubmit} className="mt-6 space-y-4" noValidate>
          <Field label="Email" htmlFor="email" error={errors.email}>
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              invalid={!!errors.email}
              autoFocus
            />
          </Field>
          <Field
            label="Password"
            htmlFor="password"
            error={errors.password}
            hint={isSignup ? `At least ${LIMITS.passwordMinLength} characters.` : undefined}
          >
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              required
              invalid={!!errors.password}
            />
          </Field>
          {errors.form && (
            <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
              {errors.form}
            </p>
          )}
          <Button type="submit" className="w-full" loading={loading}>
            {isSignup ? 'Create account' : 'Log in'}
          </Button>
        </form>
      </div>
      <p className="mt-6 text-sm text-muted">
        {isSignup ? 'Already have an account? ' : 'New here? '}
        <Link
          href={isSignup ? '/login' : '/signup'}
          className="font-medium text-accent hover:underline"
        >
          {isSignup ? 'Log in' : 'Create an account'}
        </Link>
      </p>
    </div>
  );
}
