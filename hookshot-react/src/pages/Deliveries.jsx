import { useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api } from '../api';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

const STATUS = {
  succeeded: { label: 'Delivered', variant: 'default' },
  pending: { label: 'Pending', variant: 'outline' },
  retrying: { label: 'Retrying', variant: 'secondary' },
  dead: { label: 'Dead', variant: 'destructive' },
};

const time = (v) => (v ? new Date(v).toLocaleTimeString() : '—');

function newKey() {
  return crypto.randomUUID ? crypto.randomUUID() : `key-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function StatusBadge({ status }) {
  const s = STATUS[status] || { label: status, variant: 'outline' };
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

// For an event's summary only the newest generation of each endpoint counts,
// so a dead delivery that was successfully redelivered no longer shows the event as failed.
function latestPerEndpoint(list) {
  const latest = new Map();
  for (const d of list) {
    const cur = latest.get(d.endpointId);
    if (!cur || d.sequence > cur.sequence) latest.set(d.endpointId, d);
  }
  return [...latest.values()];
}

function EventSummary({ list }) {
  const latest = latestPerEndpoint(list);
  if (latest.length === 0) return <Badge variant="outline">No deliveries</Badge>;
  const n = (s) => latest.filter((d) => d.status === s).length;
  if (n('succeeded') === latest.length) return <Badge>Delivered {latest.length}/{latest.length}</Badge>;
  if (n('dead')) return <Badge variant="destructive">{n('dead')} dead</Badge>;
  if (n('retrying')) return <Badge variant="secondary">Retrying</Badge>;
  return <Badge variant="outline">Pending</Badge>;
}

function AttemptHistory({ state }) {
  if (!state || state.loading) return <Skeleton className="h-16 w-full" />;
  if (state.items.length === 0) {
    return <p className="text-xs text-muted-foreground">No attempts yet: no HTTP request has been made for this delivery.</p>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>#</TableHead>
          <TableHead>Started</TableHead>
          <TableHead>Status code</TableHead>
          <TableHead>Duration</TableHead>
          <TableHead>Result</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {state.items.map((a) => (
          <TableRow key={a._id}>
            <TableCell>{a.attemptNumber}</TableCell>
            <TableCell>{time(a.startedAt)}</TableCell>
            <TableCell>{a.statusCode ?? '—'}</TableCell>
            <TableCell>{a.durationMs != null ? `${a.durationMs} ms` : '—'}</TableCell>
            <TableCell>{a.success ? 'Success' : a.error || 'Failed'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default function Deliveries() {
  const [events, setEvents] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [endpoints, setEndpoints] = useState([]);
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(false);
  const [open, setOpen] = useState({});             // deliveryId -> history panel open?
  const [attempts, setAttempts] = useState({});     // deliveryId -> { loading, items }
  const [redelivering, setRedelivering] = useState({});

  const openRef = useRef({});                       // lets the socket handler see which panels are open
  const keysRef = useRef({});                       // one Idempotency-Key per intended redelivery
  const busyRef = useRef({});                       // blocks a second click while a request is running
  useEffect(() => { openRef.current = open; }, [open]);

  // ---------- loading (MongoDB, through the authenticated API, is the source of truth) ----------
  async function loadAttempts(id) {
    try {
      const { status, data } = await api.getAttempts(id);
      setAttempts((p) => ({ ...p, [id]: { loading: false, items: status === 200 ? data : [] } }));
    } catch {
      setAttempts((p) => ({ ...p, [id]: { loading: false, items: [] } }));
    }
  }

  async function loadAll() {
    try {
      const [ev, dl, ep] = await Promise.all([api.listEvents(), api.listDeliveriesRecent(), api.listEndpoints()]);
      if (ev.status === 200) setEvents(ev.data);
      if (dl.status === 200) setDeliveries(dl.data);
      if (ep.status === 200) setEndpoints(ep.data);
      Object.keys(openRef.current).filter((id) => openRef.current[id]).forEach(loadAttempts);
    } catch (err) {
      console.error('Failed to load deliveries', err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadAll(); }, []);

  // ---------- live updates (Step 6) ----------
  useEffect(() => {
    const token = localStorage.getItem('hookshot_token');
    if (!token) return;

    const socket = io('http://localhost:5001', { auth: { token } });

    socket.on('connect', () => { setLive(true); loadAll(); });   // (re)connected: reload the real state
    socket.on('disconnect', () => setLive(false));

    socket.on('delivery:update', (d) => {
      let known = true;
      setDeliveries((prev) => {
        const i = prev.findIndex((x) => x._id === d._id);
        if (i === -1) { known = false; return prev; }
        if (prev[i].updatedAt && new Date(d.updatedAt) < new Date(prev[i].updatedAt)) return prev;   // stale message
        const next = [...prev];
        next[i] = { ...next[i], ...d };
        return next;
      });
      if (!known) loadAll();                                  // a delivery we haven't loaded yet
      if (openRef.current[d._id]) loadAttempts(d._id);        // its history panel is open: it has a new attempt
    });

    return () => socket.disconnect();
  }, []);

  // Safety net: Pub/Sub is not guaranteed, so while anything is in flight also reload every 10 s
  useEffect(() => {
    const inFlight = deliveries.some((d) => d.status === 'pending' || d.status === 'retrying');
    if (!inFlight) return;
    const t = setInterval(loadAll, 10000);
    return () => clearInterval(t);
  }, [deliveries]);

  // ---------- actions ----------
  function toggle(id) {
    const willOpen = !open[id];
    setOpen((p) => ({ ...p, [id]: willOpen }));
    if (willOpen) {
      setAttempts((p) => ({ ...p, [id]: { loading: true, items: p[id]?.items || [] } }));
      loadAttempts(id);
    }
  }

  async function redeliver(d) {
    const id = d._id;
    if (busyRef.current[id]) return;
    busyRef.current[id] = true;
    setRedelivering((p) => ({ ...p, [id]: true }));
    try {
      // The same key is reused if this click is repeated, so only one generation is ever created
      keysRef.current[id] ||= newKey();
      const { status, data, headers } = await api.redeliver(id, keysRef.current[id]);

      if (status === 201) {
        toast.success(`Redelivery queued as generation #${data.sequence}.`);
        delete keysRef.current[id];
      } else if (status === 200) {
        toast.success('That redelivery was already created.');
        delete keysRef.current[id];
      } else if (status === 429) {
        toast.error(`Too many requests. Retry in ${headers.get('retry-after') || 'a minute'}s.`);
      } else {
        toast.error(data?.error || 'Could not redeliver.');
        delete keysRef.current[id];
      }
    } catch {
      toast.error('Network problem. Click again: the same key is reused, so no duplicate is created.');
    } finally {
      busyRef.current[id] = false;
      setRedelivering((p) => ({ ...p, [id]: false }));
      loadAll();
    }
  }

  // ---------- derived data ----------
  const urlById = useMemo(() => Object.fromEntries(endpoints.map((e) => [e._id, e.url])), [endpoints]);

  const byEvent = useMemo(() => {
    const map = {};
    for (const d of deliveries) (map[d.eventId] ||= []).push(d);
    for (const list of Object.values(map)) {
      list.sort((a, b) => a.endpointId.localeCompare(b.endpointId) || a.sequence - b.sequence);
    }
    return map;
  }, [deliveries]);

  // ---------- screen ----------
  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Deliveries</h1>
          <p className="text-muted-foreground mt-1">Every event, where it was sent, and what happened.</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground flex items-center gap-1">
            <span className={`inline-block size-2 rounded-full ${live ? 'bg-green-500' : 'bg-muted-foreground/40'}`} />
            {live ? 'Live' : 'Reconnecting…'}
          </span>
          <Button variant="outline" size="sm" onClick={loadAll}>Refresh</Button>
        </div>
      </div>

      {loading ? (
        <>
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </>
      ) : events.length === 0 ? (
        <Card>
          <CardContent className="pt-6">
            <p className="text-muted-foreground text-sm text-center py-6">No events yet. Send one from the Events page.</p>
          </CardContent>
        </Card>
      ) : (
        events.map((ev) => {
          const list = byEvent[ev._id] || [];
          return (
            <Card key={ev._id}>
              <CardContent className="pt-6 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-medium">{ev.type}</span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      {new Date(ev.createdAt).toLocaleString()} · event …{ev._id.slice(-6)}
                    </span>
                  </div>
                  <EventSummary list={list} />
                </div>

                {list.length === 0 && (
                  <p className="text-xs text-muted-foreground">No deliveries for this event (it had no active endpoints, or it is older than the loaded history).</p>
                )}

                {list.map((d) => {
                  const redeliveredAs = deliveries.filter((x) => x.redeliveryOf === d._id);
                  return (
                    <div key={d._id} className="rounded-md border p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <StatusBadge status={d.status} />
                          <span className="font-mono text-xs text-muted-foreground">#{d.sequence}</span>
                          <span className="font-mono text-sm truncate">{urlById[d.endpointId] || '(deleted endpoint)'}</span>
                        </div>
                        <div className="flex gap-2">
                          <Button size="sm" variant="ghost" onClick={() => toggle(d._id)}>
                            {open[d._id] ? 'Hide history' : 'History'}
                          </Button>
                          {d.status === 'dead' && (
                            <Button size="sm" variant="outline" disabled={!!redelivering[d._id]} onClick={() => redeliver(d)}>
                              {redelivering[d._id] ? 'Redelivering…' : 'Redeliver'}
                            </Button>
                          )}
                        </div>
                      </div>

                      <p className="text-xs text-muted-foreground">
                        {d.attemptCount} attempt{d.attemptCount === 1 ? '' : 's'}
                        {d.lastStatusCode ? ` · last status ${d.lastStatusCode}` : ''}
                        {d.lastError ? ` · ${d.lastError}` : ''}
                        {d.status === 'retrying' && d.nextRetryAt ? ` · next retry ${time(d.nextRetryAt)}` : ''}
                        {d.redeliveryOf ? ' · created by a redelivery' : ''}
                      </p>

                      {redeliveredAs.length > 0 && (
                        <p className="text-xs text-muted-foreground">
                          Redelivered as {redeliveredAs.map((x) => `#${x.sequence}`).join(', ')}
                        </p>
                      )}

                      {open[d._id] && <AttemptHistory state={attempts[d._id]} />}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          );
        })
      )}
    </div>
  );
}