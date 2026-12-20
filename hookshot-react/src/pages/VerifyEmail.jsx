import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardHeader, CardContent } from '@/components/ui/card';

export default function VerifyEmail() {
  const { email: savedEmail } = useAuth();
  const [email, setEmail] = useState(savedEmail || '');
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  async function handleSubmit(e) {
    e.preventDefault();
    setLoading(true);
    const { status, data, headers } = await api.verifyEmail(email, code.trim());
    setLoading(false);

    if (status === 200) {
      toast.success('Email verified.');
      navigate('/dashboard');
    } else if (status === 429) {
      toast.error(`Too many attempts. Try again in ${headers.get('retry-after') || 'a minute'}s.`);
    } else {
      toast.error(data?.error || 'Verification failed.');
    }
  }

  async function handleResend() {
    const { status, headers } = await api.resendVerification(email);
    if (status === 200) toast.success('If your account needs verification, a new code was sent.');
    else if (status === 429) toast.error(`Please wait ${headers.get('retry-after') || 'a minute'}s before asking again.`);
    else toast.error('Could not resend the code.');
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-background">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="text-primary font-semibold text-sm mb-1">🪝 Hookshot</div>
          <h1 className="text-xl font-semibold">Verify your email</h1>
          <p className="text-sm text-muted-foreground">Enter the 6-digit code we emailed you.</p>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="code">Verification code</Label>
              <Input id="code" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} required />
            </div>
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? 'Verifying…' : 'Verify'}
            </Button>
            <div className="flex justify-between text-sm">
              <button type="button" onClick={handleResend} className="text-primary hover:underline">Resend code</button>
              <Link to="/dashboard" className="text-muted-foreground hover:underline">Skip for now</Link>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}