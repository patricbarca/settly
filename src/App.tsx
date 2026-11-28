import { useEffect, useState } from "react";
import { useUser, useAuthPhase, setProfileName, submitPhone, verifyPhone, skipPhone, usePendingPhone } from "./lib/auth";
import { useLang, setLang, useT, tr } from "./lib/i18n";
import { resetSeed, useActiveGroup, loadGuestMode, setActiveGroup, addGroup, useGroups, useGroupsLoading, syncMyMemberAvatar } from "./lib/store";
import { useQuickAdd, assignQuickAdd, clearQuickAdd } from "./lib/quickAdd";
import { useArchivedGroups } from "./lib/archivedGroups";
import { useTheme, toggleTheme } from "./lib/theme";
import { joinByToken, getJoinPreview, type JoinResult } from "./lib/invite";
import { notifyUser } from "./lib/push";
import { ClaimMemberModal } from "./components/ClaimMemberModal";
import { QuickAddGroupPicker } from "./components/QuickAddGroupPicker";
import { Icon } from "./components/Icon";
import { Overlay } from "./components/Overlay";
import { Login } from "./components/Login";
import { Home, type HomeTab } from "./components/Home";
import { StatementsView } from "./components/StatementsView";
import { MySpending } from "./components/MySpending";
import { GroupView } from "./components/GroupView";
import { Logo } from "./components/Logo";
import { OnboardingModal } from "./components/OnboardingModal";
import { OfflineBanner } from "./components/OfflineBanner";
import { AccountModal } from "./components/AccountModal";
import { FaqModal } from "./components/FaqModal";
import { NotificationsBell } from "./components/NotificationsBell";
import { BottomNav, type NavKey } from "./components/BottomNav";
import { countUnread } from "./lib/notifications";
import { refreshNativePush } from "./lib/nativePush";
import { initIAP } from "./lib/iap";
import { drainPaymentQueue } from "./lib/walletPrefs";
import { capturePromoFromUrl, takePendingPromo } from "./lib/promoLink";
import { redeemCode } from "./lib/plan";
import { initAdTracking, trackConversion } from "./lib/adtrack";
import { FeedbackModal } from "./components/FeedbackModal";
import { AIConsentModal } from "./components/AIConsentModal";
import { registerAIConsentOpener, resolveAIConsent } from "./lib/aiConsent";
import { registerAppOpen, shouldShowFeedbackPrompt, markFeedbackPromptShown } from "./lib/feedbackPrompt";
import { AdminDashboard } from "./components/AdminDashboard";
import { InviteLanding, ACQ_KEY } from "./components/InviteLanding";
import { supabase } from "./lib/supabase";

const ADMIN_EMAIL = "paabarcad@gmail.com";

export default function App() {
  const user = useUser();
  const phase = useAuthPhase();
  // Enlace de invitación con el que se abrió la app (para la página previa al login).
  const [inviteToken] = useState(() => {
    try { return new URLSearchParams(window.location.search).get("join") || sessionStorage.getItem("settly.pendingJoin"); } catch { return null; }
  });
  const [inviteSeen, setInviteSeen] = useState(false);
  const t = useT();
  const lang = useLang();
  const theme = useTheme();
  const group = useActiveGroup();
  const allGroups = useGroups();
  const [showOnboarding, setShowOnboarding] = useState(false);
  // true = primera vez en la historia del usuario (no se puede saltar, hay
  // que verlo completo); false = reabierto a mano con el botón "?" (libre).
  const [onboardingForced, setOnboardingForced] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [showFaq, setShowFaq] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [showAIConsent, setShowAIConsent] = useState(false);
  // Resultado del enlace de regalo de Pro (?pro=CODIGO): "ok" o la clave del error.
  const [promoResult, setPromoResult] = useState<string | null>(null);
  const [joinPending, setJoinPending] = useState<string | null>(null);
  const [joinFailed, setJoinFailed] = useState(false);
  const [joinPreview, setJoinPreview] = useState<{
    token: string;
    groupName: string;
    unclaimed: { id: string; name: string }[];
  } | null>(null);
  const [homeTab, setHomeTab] = useState<HomeTab>("groups");

  // "Añadir rápido" desde Siri / Atajos / Wallet (ver lib/quickAdd.ts). Con un
  // solo grupo activo va directo a él; con varios SIEMPRE se pregunta, aunque
  // haya uno abierto: si no, un gasto dictado días después caería en silencio
  // en el último grupo que dejaste abierto.
  const quick = useQuickAdd();
  const groupsLoading = useGroupsLoading();
  const { archived: localArchived } = useArchivedGroups();
  // Incluye el grupo personal (gastos solo míos): va primero en la lista.
  const pickable = allGroups.filter((g) => !localArchived.has(g.id) && !g.archived);
  // El grupo abierto primero (es la opción más probable); si no, el personal.
  const pickOrder = [...pickable].sort((a, b) => {
    const rank = (g: typeof a) => (group && g.id === group.id ? 0 : g.personal ? 1 : 2);
    return rank(a) - rank(b);
  });
  const quickReady = !!quick && !quick.groupId && !!user && (phase === "authenticated" || phase === "guest") && !groupsLoading;
  useEffect(() => {
    if (quickReady && pickable.length === 1) pickQuickGroup(pickable[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickReady, pickable.length]);
  function pickQuickGroup(id: string) {
    assignQuickAdd(id);
    setShowActivity(false);
    setShowAccount(false);
    // El personal no se abre como grupo: vive en la pestaña "Mis gastos", que
    // monta su propio AddExpense y recoge el gasto.
    if (allGroups.find((g) => g.id === id)?.personal) {
      setActiveGroup(null);
      setHomeTab("mine");
    } else setActiveGroup(id);
  }
  const unread = countUnread(allGroups);
  const navActive: NavKey = showActivity
    ? "activity"
    : showAccount
    ? "profile"
    : homeTab === "contacts" && !group
    ? "friends"
    : homeTab === "mine" && !group
    ? "mine"
    : homeTab === "bank" && !group
    ? "bank"
    : "groups";
  // La pantalla de carga se ve al menos 3s (evita un parpadeo si la sesión
  // resuelve casi al instante, p. ej. con Supabase cacheado).
  const [minLoadDone, setMinLoadDone] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setMinLoadDone(true), 3000);
    return () => clearTimeout(id);
  }, []);

  // Abre el modal de consentimiento de IA cuando alguna función lo requiere.
  useEffect(() => {
    registerAIConsentOpener(() => setShowAIConsent(true));
    return () => registerAIConsentOpener(null);
  }, []);

  // Permite abrir el perfil (AccountModal) desde cualquier parte de la app vía
  // un evento global (p. ej. el recordatorio de "completa tu método de pago").
  useEffect(() => {
    const open = () => { setShowActivity(false); setShowAccount(true); };
    window.addEventListener("settlia:open-profile", open);
    const openMine = () => { setShowActivity(false); setShowAccount(false); setActiveGroup(null); setHomeTab("mine"); };
    window.addEventListener("settlia:open-mine", openMine);
    const openBank = () => {
      setShowActivity(false); setShowAccount(false); setActiveGroup(null);
      try { sessionStorage.setItem("settlia.mineBank", "1"); } catch {}
      setHomeTab("mine");
      window.dispatchEvent(new Event("settlia:mine-bank"));
    };
    window.addEventListener("settlia:open-bank", openBank);
    return () => {
      window.removeEventListener("settlia:open-profile", open);
      window.removeEventListener("settlia:open-mine", openMine);
      window.removeEventListener("settlia:open-bank", openBank);
    };
  }, []);
  const showLoading = phase === "loading" || !minLoadDone;

  // theme-color (tiñe la barra de estado/navegador) sigue siempre al tema
  // día/noche — excepto durante el splash de carga, que fuerza su navy fijo.
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    meta.setAttribute("content", showLoading ? "#0D1B2A" : theme === "dark" ? "#0D0F14" : "#EDF0EB");
  }, [showLoading, theme]);

  // El splash es `fixed inset-0`, pero en iOS un desajuste entre el viewport
  // visual y el real puede dejar un resquicio del fondo blanco por defecto de
  // <html> asomando en un borde. Mientras dura, forzamos ese fondo a navy
  // también para que no se note ningún hueco.
  useEffect(() => {
    document.documentElement.style.background = showLoading ? "#0D1B2A" : "";
  }, [showLoading]);

  // La franja fija que tapa el notch/barra de estado (ver index.css) usa el
  // color del tema — durante el splash (fondo navy fijo, sin tema aún) se
  // ocultaría mal (blanco/gris sobre navy), así que se apaga mientras dure.
  useEffect(() => {
    document.body.classList.toggle("splash-active", showLoading);
  }, [showLoading]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("join");
    if (token) {
      sessionStorage.setItem("settly.pendingJoin", token);
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  // Pagos de comercios "Siempre a Personal" (notificación de Wallet): la acción
  // nativa los deja en cola; aquí se apuntan en Personal al abrir/volver a la app.
  useEffect(() => {
    if (phase !== "authenticated" || groupsLoading) return;
    let busy = false;
    const run = () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      void drainPaymentQueue(allGroups).finally(() => { busy = false; });
    };
    run();
    document.addEventListener("visibilitychange", run);
    return () => document.removeEventListener("visibilitychange", run);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, groupsLoading, allGroups.some((g) => g.personal)]);

  // iOS/WKWebView: al REANUDAR la app (traerla del segundo plano) el viewport
  // queda momentáneamente obsoleto y la barra inferior fija se descoloca hasta
  // un reflow (por eso cerrar+reabrir lo arreglaba). Recalculamos el alto real
  // en cada resume y forzamos un reflow para recolocarla sin cerrar la app.
  useEffect(() => {
    const fix = () => {
      const h = window.visualViewport?.height ?? window.innerHeight;
      document.documentElement.style.setProperty("--app-height", `${h}px`);
      // Lectura que fuerza el reflow → WKWebView recoloca el position:fixed.
      void document.body.offsetHeight;
    };
    const onVisible = () => { if (document.visibilityState === "visible") fix(); };
    fix();
    window.addEventListener("pageshow", fix);
    window.addEventListener("focus", fix);
    window.addEventListener("resize", fix);
    window.visualViewport?.addEventListener("resize", fix);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("pageshow", fix);
      window.removeEventListener("focus", fix);
      window.removeEventListener("resize", fix);
      window.visualViewport?.removeEventListener("resize", fix);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    if (phase === "guest") loadGuestMode();
  }, [phase]);

  useEffect(() => {
    if (phase !== "authenticated" || !user) return;
    // Procesa una invitación pendiente (settly.pendingJoin). En web el token lo
    // deja el primer useEffect desde window.location.search; en nativo lo deja
    // el listener de universal links (appUrlOpen en auth.ts), que además dispara
    // "settly:pendingjoin" para cubrir el caso de que la app ya estuviera abierta.
    const processPendingJoin = () => {
      const token = sessionStorage.getItem("settly.pendingJoin");
      if (!token) return;
      sessionStorage.removeItem("settly.pendingJoin");
      getJoinPreview(token).then((preview) => {
        // Link caducado, falso o sin conexión: antes no pasaba nada en pantalla.
        if (!preview) { setJoinFailed(true); return; }
        if (preview && preview.unclaimed.length > 0) {
          // Hay personas añadidas sin cuenta en el grupo: dejamos que el
          // invitado elija "soy yo" en vez de crear un miembro nuevo directo.
          setJoinPreview({ token, groupName: preview.groupName, unclaimed: preview.unclaimed });
          return;
        }
        joinByToken(token, user.id).then(handleJoin);
      });
    };
    processPendingJoin();
    window.addEventListener("settly:pendingjoin", processPendingJoin);
    return () => window.removeEventListener("settly:pendingjoin", processPendingJoin);
  }, [phase, user]);

  function resolveJoin(memberId?: string) {
    if (!joinPreview || !user) return;
    const { token } = joinPreview;
    setJoinPreview(null);
    joinByToken(token, user.id, memberId).then(handleJoin);
  }

  function handleJoin(r: JoinResult) {
    if (!r) { setJoinFailed(true); return; }
    if (r.status === "joined") { addGroup(r.group); setActiveGroup(r.group.id); return; }
    setJoinPending(r.groupName);
    if (r.ownerId) {
      notifyUser(r.groupId, r.ownerId, tr("joinReq.pushTitle"),
        tr("joinReq.pushBody", { name: user?.name || "?", group: r.groupName }));
    }
  }

  useEffect(() => {
    // Medición de campañas: no-op en nativo y sin IDs configurados.
    initAdTracking();
    capturePromoFromUrl();
    // Stripe vuelve a `/?upgraded=1` tras un pago completado: es el único
    // punto en web donde sabemos con certeza que la suscripción se cerró.
    // Se limpia el parámetro para que un refresh no vuelva a contarla.
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("upgraded") === "1") {
        trackConversion("pro");
        url.searchParams.delete("upgraded");
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    // Refresca el token de push nativo al iniciar sesión (Apple puede rotarlo).
    // No-op en web o si el usuario no lo activó.
    if (phase === "authenticated") {
      const promo = takePendingPromo();
      if (promo) {
        void redeemCode(promo).then((r) => setPromoResult(r.ok ? "ok" : r.error ?? "invalid"));
      }
      void refreshNativePush();
      void initIAP(); // RevenueCat: sincroniza el entitlement Pro (no-op en web)
    }
  }, [phase]);

  useEffect(() => {
    // Origen de la cuenta (enlace de invitación / "crea tu propio grupo"): solo
    // en cuentas recién creadas y una sola vez, para medir si el ciclo funciona.
    if (phase !== "authenticated" || !user?.createdAt || user.provider === "guest") return;
    let acq: string | null = null;
    try { acq = localStorage.getItem(ACQ_KEY); } catch { /* */ }
    if (!acq) return;
    try { localStorage.removeItem(ACQ_KEY); } catch { /* */ }
    if (Date.now() - new Date(user.createdAt).getTime() > 30 * 60 * 1000) return;
    void supabase.from("profiles").update({ acquired_via: acq }).eq("id", user.id).is("acquired_via", null);
  }, [phase, user?.id, user?.createdAt, user?.provider]);

  useEffect(() => {
    // Conversión "registro": SOLO cuentas recién creadas, no cada login — si
    // no, el optimizador de la campaña aprendería de usuarios recurrentes y
    // compraría tráfico que ya teníamos. Ventana de 10 min sobre created_at +
    // marca local para no repetirlo si recarga.
    if (phase !== "authenticated" || !user?.createdAt || user.provider === "guest") return;
    const age = Date.now() - new Date(user.createdAt).getTime();
    if (age > 10 * 60 * 1000) return;
    const key = `settlia.signupTracked.${user.id}`;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch { /* modo privado: preferimos medir de más que de menos */ }
    trackConversion("signup");
  }, [phase, user?.id, user?.createdAt, user?.provider]);

  useEffect(() => {
    // Propaga mi foto de perfil a la copia `member.avatar` de cada grupo si
    // difiere — la vista de grupo lee esa copia, no el `profiles.avatar` vivo.
    // Cubre el caso de la foto de Google recién cacheada y el de una foto nueva
    // subida que aún no se había reflejado en algún grupo.
    if (phase === "authenticated" && user?.avatar) {
      syncMyMemberAvatar(user.avatar);
    }
  }, [phase, user?.avatar, allGroups.length]);

  useEffect(() => {
    // El onboarding se muestra una sola vez (flag persistente). Se puede
    // volver a ver con el botón "?" de la cabecera.
    if (phase !== "authenticated" && phase !== "guest") return;
    try {
      if (localStorage.getItem("settly.onboarded")) return;
    } catch {}
    setOnboardingForced(true);
    setShowOnboarding(true);
  }, [phase]);

  useEffect(() => {
    // Recordatorio automático de feedback (~1 vez por semana). Solo para
    // usuarios autenticados (los invitados no pueden persistir), tras varias
    // aperturas y sin chocar con el onboarding.
    if (phase !== "authenticated") return;
    registerAppOpen();
    let onboarded = false;
    try { onboarded = !!localStorage.getItem("settly.onboarded"); } catch {}
    if (!onboarded || !shouldShowFeedbackPrompt()) return;
    const id = setTimeout(() => {
      markFeedbackPromptShown();
      setShowFeedback(true);
    }, 2000);
    return () => clearTimeout(id);
  }, [phase]);

  if (showLoading) {
    return (
      <div
        className="fixed inset-0 flex flex-col items-center justify-center gap-3"
        style={{ background: "#0D1B2A" }}
      >
        <div className="anim-logo-pulse">
          <Logo size={64} />
        </div>
        <div className="text-white font-brand text-2xl font-extrabold">Settlia</div>
      </div>
    );
  }

  // Quien abre un enlace de invitación sin sesión ve primero de qué grupo se
  // trata y qué es Settlia (y un "crea tu propio grupo" para los curiosos).
  if ((phase === "unauthenticated") && inviteToken && !inviteSeen) {
    return (
      <InviteLanding
        token={inviteToken}
        onJoin={() => setInviteSeen(true)}
        onOwn={() => { try { sessionStorage.removeItem("settly.pendingJoin"); } catch { /* */ } setInviteSeen(true); }}
      />
    );
  }

  if (phase === "needs_name") return <SetNameScreen />;
  if (phase === "needs_phone" || phase === "phone_otp_sent") return <PhoneScreen />;
  if (phase === "unauthenticated" || phase === "otp_sent") return <Login />;
  if (!user) return <Login />;

  return (
    <div style={{ minHeight: "calc(var(--app-height, 100dvh) + 1px)", paddingBottom: "calc(var(--bottomnav-h) + env(safe-area-inset-bottom) + 12px)" }}>
      <OfflineBanner />
      {!group && homeTab === "groups" && (
        // Fija arriba (con el fondo de la página) para que no se vaya al hacer
        // scroll; la cabecera de Home se pega justo debajo (--home-top).
        <div
          className="max-w-2xl mx-auto px-4 pt-4 flex items-center justify-end gap-2 sticky z-20 home-sticky-bar"
          style={{ top: "env(safe-area-inset-top)", height: "var(--home-top)" }}
        >
          {user.email === ADMIN_EMAIL && (
            <button
              onClick={() => setShowAdmin(true)}
              className="glass rounded-full h-8 w-8 flex items-center justify-center text-muted hover-lift"
              title="Admin"
            >
              <Icon name="chart" size={16} />
            </button>
          )}
          <button
            onClick={() => { setOnboardingForced(false); setShowOnboarding(true); }}
            className="glass rounded-full h-8 w-8 flex items-center justify-center text-muted hover-lift"
            title={t("onboard.replay")}
          >
            <Icon name="help" size={16} />
          </button>
          <button
            onClick={() => setShowFaq(true)}
            className="glass rounded-full h-8 w-8 flex items-center justify-center text-muted hover-lift"
            title={t("faq.entry")}
          >
            <Icon name="info" size={16} />
          </button>
          <button
            onClick={toggleTheme}
            className="glass rounded-full h-8 w-8 flex items-center justify-center text-muted hover-lift"
            title={theme === "dark" ? "Light" : "Dark"}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
          </button>
          <div className="glass rounded-full p-0.5 flex text-xs font-semibold">
            {(["es", "en"] as const).map((l) => (
              <button
                key={l}
                onClick={() => setLang(l)}
                className={`px-2.5 py-1 rounded-full ${lang === l ? "" : "text-muted"}`}
                style={lang === l ? { background: "var(--pill-bg)", color: "var(--pill-fg)" } : undefined}
              >
                {l.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
      )}

      {group ? <GroupView group={group} /> : homeTab === "mine" ? <MySpending /> : homeTab === "bank" ? <StatementsView /> : <Home tab={homeTab} />}

      <BottomNav
        active={navActive}
        unread={unread}
        userName={user.name}
        userAvatar={user.avatar}
        onGroups={() => {
          setActiveGroup(null);
          setHomeTab("groups");
          setShowActivity(false);
          setShowAccount(false);
        }}
        onMine={() => {
          setActiveGroup(null);
          setHomeTab("mine");
          setShowActivity(false);
          setShowAccount(false);
        }}
        onBank={() => {
          setActiveGroup(null);
          setHomeTab("mine");
          setShowActivity(false);
          setShowAccount(false);
        }}
        onFriends={() => {
          setActiveGroup(null);
          setHomeTab("contacts");
          setShowActivity(false);
          setShowAccount(false);
        }}
        onActivity={() => {
          setShowAccount(false);
          setShowActivity(true);
        }}
        onProfile={() => {
          setShowActivity(false);
          setShowAccount(true);
        }}
      />

      {quickReady && pickable.length !== 1 && (
        <QuickAddGroupPicker
          quick={quick!}
          groups={pickOrder}
          onPick={pickQuickGroup}
          onCancel={clearQuickAdd}
        />
      )}

      {joinPreview && (
        <ClaimMemberModal
          groupName={joinPreview.groupName}
          unclaimed={joinPreview.unclaimed}
          onPick={resolveJoin}
        />
      )}

      {joinPending !== null && (
        <Overlay onClose={() => setJoinPending(null)}>
          <div className="glass-strong rounded-3xl w-full max-w-sm p-6 text-center anim-pop" onClick={(e) => e.stopPropagation()}>
            <div className="text-4xl mb-2">⏳</div>
            <h3 className="font-display text-xl font-bold mb-1">{t("joinReq.sentTitle")}</h3>
            <p className="text-sm text-muted mb-4">{t("joinReq.sentBody", { group: joinPending })}</p>
            <button
              onClick={() => setJoinPending(null)}
              className="w-full rounded-2xl py-2.5 text-sm font-semibold text-white"
              style={{ background: "var(--teal)" }}
            >
              {t("common.ok")}
            </button>
          </div>
        </Overlay>
      )}

      {joinFailed && (
        <Overlay onClose={() => setJoinFailed(false)}>
          <div className="glass-strong rounded-3xl w-full max-w-sm p-6 text-center anim-pop" onClick={(e) => e.stopPropagation()}>
            <div className="text-4xl mb-2">🔗</div>
            <h3 className="font-display text-xl font-bold mb-1">{t("joinReq.failTitle")}</h3>
            <p className="text-sm text-muted mb-4">{t("joinReq.failBody")}</p>
            <button
              onClick={() => setJoinFailed(false)}
              className="w-full rounded-2xl py-2.5 text-sm font-semibold text-white"
              style={{ background: "var(--teal)" }}
            >
              {t("common.ok")}
            </button>
          </div>
        </Overlay>
      )}

      {showActivity && <NotificationsBell open={showActivity} onClose={() => setShowActivity(false)} />}
      {showAdmin && <AdminDashboard onClose={() => setShowAdmin(false)} />}
      {showAccount && <AccountModal onClose={() => setShowAccount(false)} />}
      {showFaq && <FaqModal onClose={() => setShowFaq(false)} />}

      {showFeedback && <FeedbackModal onClose={() => setShowFeedback(false)} />}
      {promoResult && (
        <Overlay onClose={() => setPromoResult(null)}>
          <div className="glass-strong rounded-3xl w-full max-w-sm p-6 text-center anim-pop" onClick={(e) => e.stopPropagation()}>
            <div className="text-4xl mb-2">{promoResult === "ok" ? "🎁" : "😕"}</div>
            <h3 className="font-display text-xl font-bold mb-1">
              {promoResult === "ok" ? t("promo.okTitle") : t("promo.errTitle")}
            </h3>
            <p className="text-sm text-muted mb-4">
              {promoResult === "ok"
                ? t("promo.okBody")
                : t(({ expired: "code.err.expired", exhausted: "code.err.exhausted", network: "code.err.network" } as Record<string, string>)[promoResult] ?? "code.err.invalid")}
            </p>
            <button
              onClick={() => setPromoResult(null)}
              className="w-full rounded-2xl py-2.5 text-sm font-semibold text-white"
              style={{ background: "var(--teal)" }}
            >
              {t("promo.close")}
            </button>
          </div>
        </Overlay>
      )}
      {showAIConsent && (
        <AIConsentModal
          onDecide={(ok) => { resolveAIConsent(ok); setShowAIConsent(false); }}
        />
      )}

      {showOnboarding && (
        <OnboardingModal
          canSkip={!onboardingForced}
          onDone={() => {
            try { localStorage.setItem("settly.onboarded", "1"); } catch {}
            setShowOnboarding(false);
          }}
        />
      )}

      <footer className="max-w-2xl mx-auto px-4 text-center text-xs text-muted pb-10 leading-relaxed">
        {phase === "guest" ? (
          <>
            {t("app.footer")}{" "}
            <button onClick={resetSeed} className="lk underline">
              {t("app.resetDemo")}
            </button>
          </>
        ) : (
          <>
            {t("app.footerCloud")}{" "}
            <a href="mailto:hello@settlia.app" className="lk underline">
              hello@settlia.app
            </a>
          </>
        )}
      </footer>
    </div>
  );
}

function SetNameScreen() {
  const t = useT();
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit() {
    if (!name.trim() || loading) return;
    setLoading(true);
    await setProfileName(name.trim());
    setLoading(false);
  }

  return (
    <div className="min-h-full flex items-center justify-center p-4">
      <div className="glass-strong rounded-3xl p-8 w-full max-w-sm text-center anim-pop">
        <div className="flex justify-center mb-4">
          <Logo size={48} />
        </div>
        <h2 className="font-display text-2xl font-bold mb-1">{t("login.namePrompt")}</h2>
        <p className="text-sm text-muted mb-5">{t("login.nameHint")}</p>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder={t("login.name")}
          className="glass rounded-xl px-3 py-2.5 text-sm w-full mb-3"
        />
        <button
          onClick={submit}
          disabled={!name.trim() || loading}
          className="w-full rounded-full px-4 py-3 font-semibold text-white hover-lift disabled:opacity-50"
          style={{ background: "var(--ink)" }}
        >
          {t("login.continue")}
        </button>
      </div>
    </div>
  );
}

function PhoneScreen() {
  const t = useT();
  const phase = useAuthPhase();
  const pendingPhone = usePendingPhone();
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    const p = phone.trim();
    if (!p || loading) return;
    setLoading(true);
    setError("");
    try {
      await submitPhone(p);
    } catch (e: any) {
      setError(e.message ?? t("phone.errorSend"));
    } finally {
      setLoading(false);
    }
  }

  async function verify() {
    if (otp.length < 6 || !pendingPhone || loading) return;
    setLoading(true);
    setError("");
    try {
      await verifyPhone(pendingPhone, otp.trim());
    } catch {
      setError(t("phone.errorOtp"));
    } finally {
      setLoading(false);
    }
  }

  async function resend() {
    if (!pendingPhone || loading) return;
    setLoading(true);
    setError("");
    setOtp("");
    try {
      await submitPhone(pendingPhone);
    } catch (e: any) {
      setError(e.message ?? t("phone.errorSend"));
    } finally {
      setLoading(false);
    }
  }

  if (phase === "phone_otp_sent" && pendingPhone) {
    return (
      <div className="min-h-full flex items-center justify-center p-4">
        <div className="glass-strong rounded-3xl p-8 w-full max-w-sm text-center anim-pop">
          <div className="flex justify-center mb-4"><Logo size={48} /></div>
          <div className="text-4xl mb-3">📱</div>
          <h2 className="font-display text-2xl font-bold mb-1">{t("phone.checkTitle")}</h2>
          <p className="text-sm text-muted mb-5">
            {t("phone.otpSent")} <strong>{pendingPhone}</strong>
          </p>
          <input
            autoFocus
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
            onKeyDown={(e) => e.key === "Enter" && verify()}
            placeholder="123456"
            inputMode="numeric"
            className="glass rounded-xl px-3 py-3 w-full text-center text-3xl tracking-[0.5em] font-mono mb-3"
          />
          {error && <p className="text-red-500 text-xs mb-3 text-center">{error}</p>}
          <button
            onClick={verify}
            disabled={otp.length < 6 || loading}
            className="w-full rounded-full px-4 py-3 font-semibold text-white hover-lift disabled:opacity-50"
            style={{ background: "var(--ink)" }}
          >
            {loading ? t("login.verifying") : t("login.verify")}
          </button>
          <button onClick={resend} disabled={loading} className="lk text-sm w-full text-center mt-3">
            {loading ? t("login.sending") : t("login.resend")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full flex items-center justify-center p-4">
      <div className="glass-strong rounded-3xl p-8 w-full max-w-sm text-center anim-pop">
        <div className="flex justify-center mb-4"><Logo size={48} /></div>
        <div className="text-4xl mb-3">📱</div>
        <h2 className="font-display text-2xl font-bold mb-1">{t("phone.title")}</h2>
        <p className="text-sm text-muted mb-5">{t("phone.hint")}</p>
        <input
          autoFocus
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send()}
          placeholder="+1 234 567 8900"
          type="tel"
          className="glass rounded-xl px-3 py-2.5 text-sm w-full mb-3"
        />
        {error && <p className="text-red-500 text-xs mb-3 text-center">{error}</p>}
        <button
          onClick={send}
          disabled={!phone.trim() || loading}
          className="w-full rounded-full px-4 py-3 font-semibold text-white hover-lift disabled:opacity-50"
          style={{ background: "var(--ink)" }}
        >
          {loading ? t("login.sending") : t("phone.send")}
        </button>
        <button onClick={skipPhone} className="lk text-sm w-full text-center mt-3 text-muted">
          {t("phone.skip")}
        </button>
      </div>
    </div>
  );
}
