import { useEffect, useState } from 'react';
import { api } from '../api';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from '@/components/ui/select';
import {
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell,
} from '@/components/ui/table';
import ShinyText from '../components/ShinyText';
import { Badge } from '@/components/ui/badge';
import { io } from 'socket.io-client';

const PRESET_TYPES = [
  'invoice.paid',
  'order.shipped',
  'payment.failed',
  'user.created',
  'subscription.cancelled',
];
const CUSTOM_VALUE = '__custom__';

function newKey() {
  return crypto.randomUUID ? crypto.randomUUID() : `key-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function RowSkeleton() {
  return (
    <TableRow>
      <TableCell><Skeleton className="h-4 w-32" /></TableCell>
      <TableCell><Skeleton className="h-4 w-40" /></TableCell>
      <TableCell><Skeleton className="h-4 w-8" /></TableCell>
      <TableCell><Skeleton className="h-4 w-20" /></TableCell>
    </TableRow>
  );
}

function DeliveryBadge({ list }) {
  if (!list.length) return <span className="text-muted-foreground text-sm">—</span>;
  const n = (s) => list.filter((d) => d.status === s).length;
  if (n('succeeded') === list.length) return <Badge>Delivered {list.length}/{list.length}</Badge>;
  if (n('dead')) return <Badge variant="destructive">{n('dead')} failed</Badge>;
  if (n('retrying')) return <Badge variant="secondary">Retrying</Badge>;
  return <Badge variant="outline">Pending</Badge>;
}

export default function Events() {
  const [events, setEvents] = useState([]);
  const [type, setType] = useState('invoice.paid');
  const [selectValue, setSelectValue] = useState('invoice.paid');
  const [idempotencyKey, setIdempotencyKey] = useState(newKey());
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [deliveries, setDeliveries] = useState([]);

  async function refresh() {
  try {
    const [ev, dl] = await Promise.all([api.listEvents(), api.listDeliveries()]);
    if (ev.status === 200) setEvents(ev.data);
    if (dl.status === 200) setDeliveries(dl.data);
  } catch (err) {
    console.error('Failed to load events/deliveries', err);
  } finally {
    setLoading(false);
  }
}
useEffect(() => { refresh(); }, []);

  // Step 6: live delivery updates over Socket.io, authenticated with the same JWT
  useEffect(() => {
    const token = localStorage.getItem('hookshot_token');
    if (!token) return;

    const socket = io('http://localhost:5001', { auth: { token } });

    // Connected or reconnected: reload the real state from the API (MongoDB is the source of truth)
    socket.on('connect', () => { refresh(); });

    socket.on('delivery:update', (d) => {
      let known = true;
      setDeliveries((prev) => {
        const i = prev.findIndex((x) => x._id === d._id);
        if (i === -1) { known = false; return prev; }
        if (prev[i].updatedAt && new Date(d.updatedAt) < new Date(prev[i].updatedAt)) return prev;   // ignore stale messages
        const next = [...prev];
        next[i] = { ...next[i], ...d };
        return next;
      });
      if (!known) refresh();   // a delivery we haven't loaded yet (for example from another tab): reload
    });

    return () => socket.disconnect();
  }, []);

useEffect(() => {
  const inFlight = deliveries.some((d) => d.status === 'pending' || d.status === 'retrying');
  if (!inFlight) return;
  const t = setInterval(refresh, 2000);
  return () => clearInterval(t);
}, [deliveries]);

  function handleSelectChange(value) {
    setSelectValue(value);
    if (value !== CUSTOM_VALUE) {
      setType(value);
    } else {
      setType('');
    }
  }

  async function send(keyOverride) {
    setSending(true);
    const key = keyOverride || idempotencyKey;
    const { status, data, headers } = await api.sendEvent(type, { source: 'dashboard' }, key);
    setSending(false);

    if (status === 201) {
      toast.success('Event sent.');
    } else if (status === 200) {
      toast.success('Same key as before — original event returned, no duplicate created.');
    } else if (status === 429) {
      toast.error(`Rate limited. Retry in ${headers.get('retry-after') || '60'}s.`);
    } else {
      toast.error(data?.error || 'Could not send event.');
    }
    setIdempotencyKey(newKey());
    refresh();
  }

  async function resendLast() {
    if (!events.length) return;
    toast('Resending with the same idempotency key as the last event…');
    await send(events[0].idempotencyKey);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
  <ShinyText
    text="Events"
    speed={2}
    delay={0.5}
    color="var(--muted-foreground)"
    shineColor="var(--foreground)"
    spread={120}
    direction="left"
  />
</h1>
        <p className="text-muted-foreground mt-1">Events your backend has sent to Hookshot.</p>
      </div>

      <Card>
        <CardContent className="pt-6 space-y-3">
          <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex gap-3 items-end flex-wrap">
            <div className="flex-1 min-w-50 space-y-2">
              <Label>Event type</Label>
              <Select value={selectValue} onValueChange={handleSelectChange}>
                <SelectTrigger>
                  <SelectValue placeholder="Select an event type" />
                </SelectTrigger>
                <SelectContent>
                  {PRESET_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>{t}</SelectItem>
                  ))}
                  <SelectItem value={CUSTOM_VALUE}>Custom…</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button type="submit" disabled={sending || !type}>{sending ? 'Sending…' : 'Send event'}</Button>
          </form>

          {selectValue === CUSTOM_VALUE && (
            <div className="space-y-2">
              <Label htmlFor="customType">Custom event type</Label>
              <Input
                id="customType"
                placeholder="e.g. refund.issued"
                value={type}
                onChange={(e) => setType(e.target.value)}
                required
              />
            </div>
          )}

          <button
            type="button"
            className="text-sm text-primary hover:underline"
            onClick={() => setShowAdvanced((s) => !s)}
          >
            {showAdvanced ? 'Hide' : 'Show'} idempotency key
          </button>

          {showAdvanced && (
            <div className="space-y-2">
              <Label htmlFor="key">Idempotency-Key (sending the same key twice returns the original event, not a duplicate)</Label>
              <Input id="key" className="font-mono text-sm" value={idempotencyKey} onChange={(e) => setIdempotencyKey(e.target.value)} />
            </div>
          )}

          {events.length > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={resendLast}>
              Resend last event (same key — proves no duplicate is created)
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6">
          {loading ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Endpoints notified</TableHead>
                  <TableHead>Delivery</TableHead>
                  <TableHead>Sent</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <RowSkeleton />
                <RowSkeleton />
                <RowSkeleton />
              </TableBody>
            </Table>
          ) : events.length === 0 ? (
            <p className="text-muted-foreground text-sm text-center py-6">No events yet — send one above.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Endpoints notified</TableHead>
                  <TableHead>Delivery</TableHead>  
                  <TableHead>Sent</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((ev) => (
                  <TableRow key={ev._id}>
                    <TableCell>{ev.type}</TableCell>
                    <TableCell>{ev.endpointIds?.length || 0}</TableCell>
                    <TableCell>                               
                         <DeliveryBadge list={deliveries.filter((d) => d.eventId === ev._id)} />
                    </TableCell>
                    <TableCell>{new Date(ev.createdAt).toLocaleTimeString()}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

