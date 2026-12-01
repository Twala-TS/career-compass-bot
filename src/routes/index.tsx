import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Radar,
  Bell,
  GraduationCap,
  Globe,
  Clock,
  ExternalLink,
  Loader2,
  LogOut,
  RefreshCw,
  CheckCheck,
} from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/hooks/useSession";
import { runScanNow } from "@/lib/scan.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "OppWatch — learnership, internship & job alerts for your course" },
      {
        name: "description",
        content:
          "OppWatch checks MICT SETA, FoodBev, Eskom, Sasol, SITA and bursary sites twice a day and alerts you when a learnership, internship or job matches the course you studied.",
      },
      { property: "og:title", content: "OppWatch — opportunity alerts for your course" },
      {
        property: "og:description",
        content:
          "A bot that watches South African SETA, utility and bursary sites and alerts you when something matches your course.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Home,
});

const SAST = "Africa/Johannesburg";

function sastNow() {
  const parts = new Intl.DateTimeFormat("en-ZA", {
    timeZone: SAST,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  return { hour, label: `${String(hour).padStart(2, "0")}:${minute}` };
}

function shiftStatus(hour: number) {
  if (hour >= 8 && hour < 12) return { state: "Working", detail: "Morning shift until 12:00" };
  if (hour === 12) return { state: "On break", detail: "Back at 13:00" };
  if (hour >= 13 && hour < 16)
    return { state: "Working", detail: "Afternoon shift until 16:00" };
  return { state: "Sleeping", detail: "Next shift starts at 08:00" };
}

function Home() {
  const { session, user, loading } = useSession();
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-hero">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
    );
  }
  return session ? <Dashboard userId={user!.id} email={user!.email ?? ""} /> : <Landing />;
}

function Landing() {
  const { hour, label } = sastNow();
  const status = shiftStatus(hour);

  return (
    <main className="min-h-screen bg-hero">
      <div className="mx-auto max-w-4xl px-5 py-16">
        <div className="flex items-center gap-2">
          <Radar className="size-6 text-primary" />
          <span className="font-display text-xl font-bold">OppWatch</span>
        </div>

        <h1 className="mt-14 text-4xl font-bold leading-tight sm:text-5xl">
          A bot that hunts learnerships, internships and jobs
          <span className="text-primary"> for your course</span>.
        </h1>
        <p className="mt-5 max-w-xl text-lg text-muted-foreground">
          It checks MICT SETA, FoodBev, Eskom, Sasol, SITA and bursary pages on a fixed
          schedule and flags only the posts that match what you studied.
        </p>

        <div className="mt-8 flex flex-wrap gap-3">
          <Button asChild size="lg">
            <Link to="/auth">Get my alerts</Link>
          </Button>
          <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm">
            <Clock className="size-4 text-accent" />
            <span className="text-muted-foreground">
              {label} SAST · {status.state}
            </span>
          </div>
        </div>

        <div className="mt-16 grid gap-4 sm:grid-cols-3">
          {[
            {
              icon: GraduationCap,
              title: "Matched to your course",
              body: "Add your course and extra keywords. Only matching posts reach you.",
            },
            {
              icon: Clock,
              title: "Works office hours",
              body: "08:00–12:00, an hour's break, then 13:00–16:00. Sleeps overnight.",
            },
            {
              icon: Bell,
              title: "Alerts you",
              body: "New finds land in your alerts feed the moment the bot spots them.",
            },
          ].map((f) => (
            <Card key={f.title} className="shadow-card">
              <CardHeader className="pb-2">
                <f.icon className="size-5 text-primary" />
                <CardTitle className="mt-2 text-base">{f.title}</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">{f.body}</CardContent>
            </Card>
          ))}
        </div>
      </div>
    </main>
  );
}

function Dashboard({ userId, email }: { userId: string; email: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const scan = useServerFn(runScanNow);
  const { hour, label } = sastNow();
  const status = shiftStatus(hour);

  const profileQuery = useQuery({
    queryKey: ["profile", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("id, course, keywords, email_alerts, full_name")
        .eq("id", userId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const matchesQuery = useQuery({
    queryKey: ["matches", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("matches")
        .select(
          "id, seen, matched_terms, created_at, postings(title, url, category, source_name, snippet)",
        )
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data ?? [];
    },
  });

  const sourcesQuery = useQuery({
    queryKey: ["sources"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sources")
        .select("id, name, url, enabled, last_checked_at, last_status")
        .order("name");
      if (error) throw error;
      return data ?? [];
    },
  });

  const [course, setCourse] = useState("");
  const [keywords, setKeywords] = useState("");
  const [emailAlerts, setEmailAlerts] = useState(true);

  useEffect(() => {
    const p = profileQuery.data;
    if (!p) return;
    setCourse(p.course ?? "");
    setKeywords((p.keywords ?? []).join(", "));
    setEmailAlerts(p.email_alerts ?? true);
  }, [profileQuery.data]);

  const saveProfile = useMutation({
    mutationFn: async () => {
      const { error } = await supabase
        .from("profiles")
        .update({
          course: course.trim() || null,
          keywords: keywords
            .split(",")
            .map((k) => k.trim())
            .filter(Boolean),
          email_alerts: emailAlerts,
        })
        .eq("id", userId);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Saved. The bot will use this on its next round.");
      qc.invalidateQueries({ queryKey: ["profile", userId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const runNow = useMutation({
    mutationFn: async () => await scan({ data: undefined }),
    onSuccess: (res) => {
      const found = typeof res === "object" && res && "newMatches" in res ? res.newMatches : 0;
      toast.success(found ? `Found ${found} new course-relevant match(es).` : "Checked all sites — no new course-relevant matches.");
      qc.invalidateQueries({ queryKey: ["matches", userId] });
      qc.invalidateQueries({ queryKey: ["sources"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const markAllSeen = useMutation({
    mutationFn: async () => {
      const { error } = await supabase
        .from("matches")
        .update({ seen: true })
        .eq("user_id", userId)
        .eq("seen", false);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["matches", userId] }),
  });

  const matches = matchesQuery.data ?? [];
  const unseen = matches.filter((m) => !m.seen).length;
  const hasProfile = Boolean(profileQuery.data?.course || (profileQuery.data?.keywords ?? []).length);

  return (
    <main className="min-h-screen bg-hero pb-20">
      <header className="border-b border-border/70 bg-card/40 backdrop-blur">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-3 px-5 py-4">
          <Radar className="size-5 text-primary" />
          <span className="font-display text-lg font-bold">OppWatch</span>
          <Badge variant="outline" className="gap-1 border-accent/50 text-accent">
            <Clock className="size-3" />
            {label} SAST · {status.state}
          </Badge>
          <div className="ml-auto flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                await supabase.auth.signOut();
                navigate({ to: "/auth" });
              }}
            >
              <LogOut className="size-4" />
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl px-5 py-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold">
              {unseen > 0 ? `${unseen} new opportunit${unseen === 1 ? "y" : "ies"}` : "No new alerts"}
            </h1>
            <p className="text-sm text-muted-foreground">{status.detail}</p>
          </div>
          <div className="flex gap-2">
            {unseen > 0 && (
              <Button variant="outline" size="sm" onClick={() => markAllSeen.mutate()}>
                <CheckCheck className="mr-2 size-4" /> Mark all read
              </Button>
            )}
            <Button size="sm" onClick={() => runNow.mutate()} disabled={runNow.isPending}>
              {runNow.isPending ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <RefreshCw className="mr-2 size-4" />
              )}
              Check now
            </Button>
          </div>
        </div>

        {!hasProfile && (
          <Card className="mt-6 border-primary/40 shadow-card">
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Tell the bot what you studied</CardTitle>
              <CardDescription>
                Without a course it can&apos;t match anything to you. Open the “My course” tab
                below.
              </CardDescription>
            </CardHeader>
          </Card>
        )}

        <Tabs defaultValue="alerts" className="mt-6">
          <TabsList>
            <TabsTrigger value="alerts">
              <Bell className="mr-2 size-4" /> Alerts
            </TabsTrigger>
            <TabsTrigger value="course">
              <GraduationCap className="mr-2 size-4" /> My course
            </TabsTrigger>
            <TabsTrigger value="sites">
              <Globe className="mr-2 size-4" /> Sites
            </TabsTrigger>
          </TabsList>

          <TabsContent value="alerts" className="mt-5 space-y-3">
            {matchesQuery.isLoading && (
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            )}
            {!matchesQuery.isLoading && matches.length === 0 && (
              <Card className="shadow-card">
                <CardContent className="py-10 text-center text-sm text-muted-foreground">
                  Nothing yet. The bot posts matches here as soon as it finds them.
                </CardContent>
              </Card>
            )}
            {matches.map((m) => {
              const post = m.postings;
              if (!post) return null;
              return (
                <Card key={m.id} className={`shadow-card ${m.seen ? "opacity-70" : ""}`}>
                  <CardContent className="flex flex-wrap items-start gap-3 py-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge className="capitalize">{post.category}</Badge>
                        <span className="text-xs text-muted-foreground">{post.source_name}</span>
                        {!m.seen && (
                          <span className="size-2 rounded-full bg-primary" aria-label="new" />
                        )}
                      </div>
                      <p className="mt-2 font-medium leading-snug">{post.title}</p>
                      {m.matched_terms.length > 0 && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Matched: {m.matched_terms.join(", ")}
                        </p>
                      )}
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <a href={post.url} target="_blank" rel="noopener noreferrer">
                        Open <ExternalLink className="ml-2 size-3.5" />
                      </a>
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </TabsContent>

          <TabsContent value="course" className="mt-5">
            <Card className="shadow-card">
              <CardHeader>
                <CardTitle className="text-base">What should the bot look for?</CardTitle>
                <CardDescription>Signed in as {email}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="space-y-2">
                  <Label htmlFor="course">Course you studied</Label>
                  <Input
                    id="course"
                    value={course}
                    onChange={(e) => setCourse(e.target.value)}
                    placeholder="Information Technology"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="keywords">Extra keywords (comma separated)</Label>
                  <Input
                    id="keywords"
                    value={keywords}
                    onChange={(e) => setKeywords(e.target.value)}
                    placeholder="software, networking, data, IT support"
                  />
                  <p className="text-xs text-muted-foreground">
                    Your course or a recognised related qualification must match first.
                    Extra keywords only refine those relevant results; they cannot trigger
                    unrelated opportunities.
                  </p>
                </div>
                <div className="flex items-center justify-between rounded-lg border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Email me new matches</p>
                    <p className="text-xs text-muted-foreground">
                      Turns on once an email sender address is set up for this app.
                    </p>
                  </div>
                  <Switch checked={emailAlerts} onCheckedChange={setEmailAlerts} />
                </div>
                <Button onClick={() => saveProfile.mutate()} disabled={saveProfile.isPending}>
                  {saveProfile.isPending && <Loader2 className="mr-2 size-4 animate-spin" />}
                  Save
                </Button>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="sites" className="mt-5 space-y-3">
            {(sourcesQuery.data ?? []).map((s) => (
              <Card key={s.id} className="shadow-card">
                <CardContent className="flex flex-wrap items-center gap-3 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{s.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{s.url}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {s.last_checked_at
                        ? `Last checked ${new Date(s.last_checked_at).toLocaleString("en-ZA", { timeZone: SAST })}`
                        : "Not checked yet"}
                      {s.last_status && s.last_status !== "ok" ? ` · ${s.last_status}` : ""}
                    </p>
                  </div>
                  <Badge variant={s.enabled ? "default" : "outline"}>
                    {s.enabled ? "Watching" : "Paused"}
                  </Badge>
                </CardContent>
              </Card>
            ))}
          </TabsContent>
        </Tabs>
      </div>
    </main>
  );
}
