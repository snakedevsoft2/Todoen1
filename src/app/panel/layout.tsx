import Link from "next/link";
import { after } from "next/server";
import { enviarProgramados } from "@/lib/envios-crm";
import { aiEnabled } from "@/lib/ai";
import { SUGERENCIAS_IA } from "@/lib/sugerencias-ia";
import { AsistenteFlotante } from "@/components/AsistenteFlotante";
import { requireSession } from "@/lib/auth";
import { BUSINESS_LABEL, logoUrl, publicPath } from "@/lib/nav";
import { GRUPO_LABEL, menuAgrupado, menuDe, modulosDe, type NavGroup } from "@/lib/modules";
import { MENU_ADMIN_CHOPO, accionesExtraDeEmpleado, esAdminDeChopo } from "@/lib/chopo";
import { etiquetaDeRol, fotoPerfil } from "@/lib/staff";
import {
  MENU_EMPLEADO_ASISTENCIA,
  MENU_LAVADOR,
  esEmpleadoDeAsistencia,
  esLavadorDeLavadero,
  tienePaginaPublica,
} from "@/lib/permisos";
import { Shell } from "@/components/Shell";
import { Icon } from "@/components/Icon";
import { logoutAction } from "@/actions/auth";
import { ThemeStyle } from "@/components/ThemeStyle";
import { AVISOS_DUENA_MB, esManicuristaDeMbNails, esMbNails, MENU_MANICURISTA } from "@/lib/mb-nails";
import { RegistrarVisita } from "@/components/RegistrarVisita";
import { PrepararSinConexion } from "@/components/PrepararSinConexion";
import { AvisoSinConexion } from "@/components/AvisoSinConexion";
import { AvisoDePago } from "@/components/AvisoDePago";
import { PagoVencido } from "@/components/PagoVencido";
import { bloqueoPorPago } from "@/lib/pagos";
import { correoDeLaSesion, esAdmin } from "@/lib/admin";
import { ProveedorSinSenal } from "@/components/SinSenal";
import { SinPlanCompleto } from "@/components/SinPlanCompleto";
import { InstalarApp } from "@/components/InstalarApp";
import { ActivarNotificaciones } from "@/components/ActivarNotificaciones";
import { queRecibe } from "@/lib/push-textos";
import { enlaceActivarPlan, puedeInstalar } from "@/lib/plan";

export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  // requireSession() ya redirige con precision si esta pantalla no es de las
  // fijas del empleado de asistencia o del lavador (mira la ruta real pedida
  // contra su menu). Aqui solo hace falta saber cual de los dos es, para
  // armar el menu y el resto de la pantalla.
  // manicuristaOk: cuando una accion suya (Cerrada, Reprogramada) refresca la
  // pantalla, este layout se vuelve a armar dentro de esa misma peticion POST,
  // que no trae x-ruta. Sin esto la mandaba otra vez a Mis citas en un bucle
  // sin fin (pantalla en blanco). En GET la ruta manda igual que siempre, y
  // cada accion revisa lo suyo con su propio requireSession.
  const sesion = await requireSession({ manicuristaOk: true });
  const { user, staff } = sesion;

  const empleado = esEmpleadoDeAsistencia(user, staff);
  const lavador = esLavadorDeLavadero(user, staff);
  // La manicurista de MB Nails tambien tiene menu fijo: sus citas y su perfil.
  const manicurista = esManicuristaDeMbNails(user, staff);

  // El menu sale del catalogo en base de datos, filtrado por el oficio, por el
  // rol y por lo que esta persona decidio ver.
  const modulos = empleado || lavador || manicurista ? [] : await modulosDe(sesion);

  // Direccion -> llave, para que el navegador solo tenga que mandar la llave
  // del apartado y nunca decida el nombre de lo que se anota.
  const rutas = Object.fromEntries(modulos.map((m) => [m.href, m.key]));

  let nav = empleado ? MENU_EMPLEADO_ASISTENCIA : lavador ? MENU_LAVADOR : manicurista ? MENU_MANICURISTA : menuDe(modulos);
  // Agrupado por categoria solo cuando hay de donde armar categorias: el menu
  // fijo del empleado de asistencia y el del lavador son cortos y no lo necesitan.
  let navGroups = empleado || lavador || manicurista ? undefined : menuAgrupado(modulos);

  // Lo de la administradora de Chopo Snacks (Cuentas por pagar, Mejores
  // clientes) no son apartados del catalogo: si lo fueran, cualquier negocio
  // del mismo tipo los podria prender. Ver lib/chopo.ts.
  if (navGroups && esAdminDeChopo(user, staff)) {
    for (const { grupo, ...item } of MENU_ADMIN_CHOPO) {
      nav = [...nav, item];
      const grupos: NavGroup[] = navGroups ?? [];
      const suyo = grupos.find((g) => g.key === grupo);
      navGroups = suyo
        ? grupos.map((g) => (g === suyo ? { ...g, items: [...g.items, item] } : g))
        : [
            ...grupos.filter((g) => g.pin !== "abajo"),
            { key: grupo, label: GRUPO_LABEL[grupo], pin: null, items: [item] },
            ...grupos.filter((g) => g.pin === "abajo"),
          ];
    }
  }

  const logo = logoUrl(user.slug, user.hasLogo, user.updatedAt);
  const foto = fotoPerfil(staff);

  // Solo la cuenta que pago instala la aplicacion y la usa sin senal (ver lib/plan.ts).
  const instalable = puedeInstalar(user);

  // Las pantallas del menu quedan guardadas en el telefono para usarlas sin senal.
  const paginasSinConexion = Array.from(new Set(["/panel", ...nav.map((i) => i.href)])).filter(
    (h) => h === "/panel" || h.startsWith("/panel/")
  );

  const logout = (
    <form action={logoutAction}>
      <button type="submit" className="btn-ghost btn-sm w-full justify-start">
        <Icon name="logout" className="h-4 w-4" />
        Cerrar sesión
      </button>
    </form>
  );

  // Las notificaciones son para todos los planes: no guardan nada en el
  // telefono, solo avisan (ver public/sw-push.js).
  // A un empleado se le ofrecen si marca asistencia: siempre en el lavadero y
  // el gestor, y en otro negocio si el dueño le dejo "Marcar".
  // La dueña de MB Nails ademas recibe las novedades de las citas.
  const avisosPush =
    staff.role === "DUENO" && esMbNails(user.businessName)
      ? AVISOS_DUENA_MB
      : queRecibe(staff.role, user.businessType, nav.some((i) => i.href === "/panel/marcar"));

  const conPagina = tienePaginaPublica(user.businessType) && !empleado && !lavador && !manicurista;

  // Los mensajes programados que ya llegaron a su hora salen cuando alguien usa
  // el panel, sin esperar al envio diario. Corre despues de responder: la
  // pagina no espera a WhatsApp ni al correo.
  after(() => enviarProgramados({ userId: user.id, limite: 20 }).then(() => undefined, () => undefined));

  // El mes vencio y no ha pagado: el dueño y todo el equipo ven la ventana de
  // pago en vez del panel, sin poder cerrarla, hasta que se registre el pago.
  // Lo de instalar va igual, para que lo guardado en el telefono tambien quede
  // con la ventana y no se pueda seguir usando sin senal.
  const bloqueo = bloqueoPorPago(user);

  return (
    <>
      <ThemeStyle brandColor={user.brandColor} theme={user.theme} />
      <RegistrarVisita rutas={rutas} />
      {instalable ? (
        <>
          {/* Sin este enlace el navegador no ofrece instalar la aplicacion. */}
          <link rel="manifest" href="/manifest.webmanifest" />
          {/* En iPhone se instala con Compartir y "Agregar a inicio": esto hace que abra como aplicacion. */}
          <meta name="apple-mobile-web-app-capable" content="yes" />
          <meta name="mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-title" content="Todoen1" />
          <meta name="apple-mobile-web-app-status-bar-style" content="default" />
          <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
          <PrepararSinConexion
            cuenta={staff.id}
            paginas={paginasSinConexion}
            archivos={[logo, foto].filter((x): x is string => Boolean(x))}
          />
        </>
      ) : (
        <SinPlanCompleto enlace={enlaceActivarPlan(user.businessName)} />
      )}
      {bloqueo ? (
        <PagoVencido
          businessName={user.businessName}
          dueno={staff.role === "DUENO"}
          vence={bloqueo.vence}
          suspendeEl={bloqueo.suspendeEl}
          logout={
            <form action={logoutAction}>
              <button type="submit" className="btn-ghost btn-sm w-full justify-center">
                <Icon name="logout" className="h-4 w-4" />
                Cerrar sesión
              </button>
            </form>
          }
        />
      ) : (
        <>
          <Shell
            nav={nav}
            navGroups={navGroups}
            businessName={user.businessName}
            businessLabel={esMbNails(user.businessName) ? "Spa de uñas" : BUSINESS_LABEL[user.businessType]}
            ownerName={staff.name}
            roleLabel={etiquetaDeRol(staff.role, user.businessType)}
            staffColor={staff.color}
            fotoPerfil={foto}
            menuPropio={staff.role === "DUENO"}
            instalar={instalable}
            notificaciones={avisosPush}
            logo={logo}
            bookingUrl={conPagina ? publicPath(user.businessType, user.slug) : undefined}
            bookingLabel="Ver mi portafolio"
            compartir={conPagina ? { ruta: publicPath(user.businessType, user.slug), qr: "/qr/" + user.slug, negocio: user.businessName } : undefined}
            admin={esAdmin(correoDeLaSesion(sesion))}
            logout={logout}
          >
            <AvisoSinConexion />
            {/* Solo al dueño: es quien puede renovar el plan. */}
            {!empleado && staff.role === "DUENO" && !esAdmin(user.email) && <AvisoDePago paidUntil={user.paidUntil} trialEndsAt={user.trialEndsAt} businessName={user.businessName} />}
            {instalable && <InstalarApp variante="aviso" />}
            {avisosPush && <ActivarNotificaciones variante="aviso" queRecibe={avisosPush} />}
            <ProveedorSinSenal cuenta={staff.id} sinConexion={instalable} role={staff.role} extras={accionesExtraDeEmpleado(user)}>
              {/* MB Nails: mientras no tenga la agenda, la dueña ve el atajo a Organizar. */}
              {staff.role === "DUENO" && esMbNails(user.businessName) && user.businessType !== "BARBERIA" && (
                <Link
                  href="/panel/organizar-mb"
                  className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-800"
                  data-aviso-organizar
                >
                  <span>
                    <strong>Organiza MB Nails:</strong> agenda de citas, tus 5 manicuristas y cada producto en su categoría.
                  </span>
                  <span className="btn-primary btn-sm shrink-0">Organizar</span>
                </Link>
              )}
              {children}
            </ProveedorSinSenal>
          </Shell>
          {/* La IA Snake flotante: solo si el servidor tiene la clave del modelo, y
              no para el empleado del gestor, que solo tiene sus pantallas. */}
          {aiEnabled() && !empleado && !manicurista && <AsistenteFlotante sugerencias={SUGERENCIAS_IA[user.businessType]} />}
        </>
      )}
    </>
  );
}
