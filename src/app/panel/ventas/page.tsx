import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { addDays, isValidDay, timeIn, todayIn } from "@/lib/dates";
import { cerosPara, money, prettyDay, pretty12h, shortDay } from "@/lib/format";
import { ITEM_NOUN, logoUrl, photoUrl } from "@/lib/nav";
import { variantLabel } from "@/lib/variants";
import { hasTeam } from "@/lib/staff";
import { esDueno, puedeHacer } from "@/lib/permisos-empleado";
import { Card, Empty, PageHeader, Stat } from "@/components/ui";
import { NewSaleForm, type VariantOption } from "@/components/NewSaleForm";
import { InvoiceActions } from "@/components/InvoiceActions";
import { ImprimirVenta } from "@/components/ImprimirVenta";
import { FacturaAutorizada, type EmisorFactura } from "@/components/FacturaAutorizada";
import { configuracionFacturacion, facturaVista } from "@/lib/facturacion";
import { TARIFAS, datosPais } from "@/lib/facturacion/paises";
import type { InvoiceData } from "@/lib/invoice";
import { SubmitButton } from "@/components/SubmitButton";
import { Icon } from "@/components/Icon";
import { deleteSaleAction, updateSaleAction, updateSalePaymentAction } from "@/actions/sales";
import { deleteDebtAction } from "@/actions/debts";
import { BotonBorrar } from "@/components/BotonBorrar";
import { avisoBorrarPendiente, avisoBorrarVenta } from "@/lib/impacto-borrado";
import { AgregarItemVenta } from "@/components/AgregarItemVenta";
import { FormSinSenal } from "@/components/SinSenal";
import { esPlanCompleto } from "@/lib/plan";
import { ordenDeCategorias } from "@/lib/categorias-negocio";
import { categoriasVisiblesParaNegocio, esChopoSnacks, normalizar, ordenParaNegocio, soloTotalVendido } from "@/lib/orden-productos";
import { vendidoDelDia } from "@/lib/vendido-del-dia";
import { serviciosConFoto } from "@/lib/imagenes";
import { esAdminDeChopo } from "@/lib/chopo";
import { VistaPreviaFactura } from "@/components/VistaPreviaFactura";
import { AgregarDelInventario } from "@/components/AgregarDelInventario";

export const dynamic = "force-dynamic";
// Pedir la factura autorizada corre en una accion de esta pagina: mandarla y
// esperar la autorizacion del SRI o la DIAN puede pasar del tiempo por defecto.
export const maxDuration = 60;

const ORIGIN_LABEL: Record<string, string> = {
  MANUAL: "Directa",
  TURNO: "Turno",
  ORDEN: "Cuenta",
  PARQUEADERO: "Parqueadero",
  LAVADO: "Lavado",
};

/** Cuanto se vendio de cada producto en un grupo de ventas, de mas a menos. */
function agruparPorProducto(
  sales: { items: { name: string; qty: number; unitPrice: number }[] }[]
): { name: string; qty: number; total: number }[] {
  const porNombre = new Map<string, { name: string; qty: number; total: number }>();
  for (const sale of sales) {
    for (const item of sale.items) {
      const fila = porNombre.get(item.name) ?? { name: item.name, qty: 0, total: 0 };
      fila.qty += item.qty;
      fila.total += item.qty * item.unitPrice;
      porNombre.set(item.name, fila);
    }
  }
  return [...porNombre.values()].sort((a, b) => b.qty - a.qty);
}

/**
 * Los productos que mas salieron en el dia, en lista (Chopo): un nombre en
 * letra grande no cabia y un abono con diez productos llenaba la pantalla.
 */
function MasVendidos({ productos }: { productos: { name: string; qty: number }[] }) {
  return (
    <div className="card-tight">
      <p className="eyebrow">Lo más vendido</p>
      <ol className="mt-2.5 space-y-1.5">
        {productos.slice(0, 5).map((p, i) => (
          <li key={p.name} className="flex items-baseline gap-2">
            <span className={"w-7 shrink-0 text-right font-bold tabular-nums " + (i === 0 ? "text-base text-strong" : "text-sm text-body")}>
              {p.qty}
            </span>
            <span className={"min-w-0 leading-snug " + (i === 0 ? "text-sm font-semibold text-strong" : "text-[13px] text-body")}>
              {p.name}
            </span>
          </li>
        ))}
      </ol>
      {productos.length > 5 && <p className="mt-1.5 text-xs text-subtle">Todos abajo, en Ventas por producto</p>}
    </div>
  );
}

const PAGO_VISTA: Record<string, string> = {
  EFECTIVO: "Efectivo",
  TARJETA: "Tarjeta",
  TRANSFERENCIA: "Transferencia",
  OTRO: "Otro",
};

export default async function VentasPage({
  searchParams,
}: {
  searchParams: Promise<{ d?: string }>;
}) {
  const { user, staff: me } = await requireSession();
  const params = await searchParams;
  const today = todayIn(user.timezone);
  const day = params.d && isValidDay(params.d) ? params.d : today;
  const isClothing = user.businessType === "ROPA";
  const esLavadero = user.businessType === "LAVADERO";
  // Con empleados de cuenta separada, cada uno ve solo las ventas que hizo;
  // el dueño las ve todas (ver lib/permisos-empleado.ts).
  const propias = esDueno(me.role);
  const soloMias = propias ? {} : { staffId: me.id };
  // Lo que pidio Chopo Snacks y ningun otro negocio tiene (ver esChopoSnacks).
  // El orden de los productos es el mismo para todos sus telefonos.
  const chopo = esChopoSnacks(user.businessName);
  // Lo demas que se le hizo (hora, vista previa, acomodar y ocultar
  // productos) es solo de su administradora: los empleados siguen viendo lo de
  // siempre. Ver lib/chopo.ts. Agregar del inventario a una venta o a un fiado
  // si es de todo Chopo, empleados incluidos (cada uno en lo suyo), y sus
  // empleados tambien borran sus ventas (ver accionesExtraDeEmpleado).
  const nuevo = esAdminDeChopo(user, me);
  const acomoda = nuevo;
  // La hora en que se guardo: no se edita, asi que no se puede cambiar ni quitar.
  const horaDe = (cuando: Date) => pretty12h(timeIn(cuando, user.timezone));

  const [sales, fiados, catalog, team, conFoto] = await Promise.all([
    db.sale.findMany({
      where: { userId: user.id, day, ...soloMias },
      orderBy: { createdAt: "desc" },
      include: {
        items: true,
        staff: { select: { name: true, color: true, commissionPct: true } },
        electronicInvoice: true,
        // Para decirle al dueño, antes de borrar, que mas cambia (ver lib/impacto-borrado.ts).
        washJob: { select: { vehiclePlate: true, vehicleType: true, vehicleColor: true } },
        order: { select: { label: true } },
        parkingTicket: { select: { plate: true } },
      },
    }),
    // Los fiados hechos desde esta pantalla (llevan llave): no son plata que
    // entro, asi que salen en la lista pero no suman en el resumen de arriba.
    // Chopo si los suma al vendido (ver lib/vendido-del-dia.ts), asi que ve
    // todos los fiados del dia, tambien los anotados en Cuentas por cobrar.
    db.debt.findMany({
      where: {
        userId: user.id,
        day,
        ...(chopo ? { principal: null } : { clientKey: { not: null } }),
        status: { not: "ANULADA" },
        ...soloMias,
      },
      orderBy: { createdAt: "desc" },
      include: { staff: { select: { name: true, color: true } }, _count: { select: { payments: true } } },
    }),
    db.service.findMany({
      where: { userId: user.id, active: true },
      orderBy: [{ category: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        price: true,
        category: true,
        updatedAt: true,
        trackStock: true,
        ventaPos: true,
        variants: {
          where: { active: true },
          orderBy: [{ size: "asc" }, { color: "asc" }],
          select: { id: true, size: true, color: true, stock: true, price: true },
        },
      },
    }),
    // La barberia reparte las ventas entre barberos; la tienda, entre empleados.
    hasTeam(user.businessType)
      ? db.staff.findMany({
          where: { userId: user.id, active: true },
          orderBy: [{ role: "asc" }, { createdAt: "asc" }],
          select: { id: true, name: true, color: true },
        })
      : Promise.resolve([]),
    serviciosConFoto({ userId: user.id, active: true }),
  ]);

  const services = catalog.map((s) => ({
    id: s.id,
    name: s.name,
    price: s.price,
    category: s.category,
    photo: photoUrl(s.id, conFoto.has(s.id), s.updatedAt),
    variants: s.trackStock
      ? (s.variants.map((v) => ({
          id: v.id,
          label: variantLabel(v),
          stock: v.stock,
          price: v.price ?? s.price,
        })) satisfies VariantOption[])
      : undefined,
  }));

  // El orden que el dueño de Chopo armo arrastrando, por categoria: el mismo
  // en todos los telefonos. Los que nunca movio no tienen lugar y van al final.
  const ordenCompartido: Record<string, string[]> = {};
  if (chopo) {
    for (const s of [...catalog].sort((a, b) => (a.ventaPos ?? 0) - (b.ventaPos ?? 0))) {
      if (s.ventaPos === null) continue;
      (ordenCompartido[s.category] ??= []).push(s.id);
    }
  }
  // Para "Agregar más": los que tienen tallas se venden escogiendo la talla.
  const paraAgregar = catalog.filter((s) => !s.trackStock).map((s) => ({ id: s.id, name: s.name, price: s.price }));

  // De las mismas ventas que se muestran: si es un empleado, ya vienen
  // filtradas a las suyas, y el resumen de arriba cuenta solo eso.
  const totalSales = sales.reduce((s, x) => s + x.total, 0);
  const itemsSold = sales.reduce((s, x) => s + x.items.reduce((n, i) => n + i.qty, 0), 0);
  const summary = {
    totalSales,
    salesCount: sales.length,
    itemsSold,
    ticketAverage: sales.length ? Math.round(totalSales / sales.length) : 0,
  };

  // Cuanto hizo cada persona en el dia. Solo tiene sentido para el dueño: un
  // empleado ya ve solo sus ventas, asi que aqui saldria nada mas su fila.
  // Chopo: el vendido del dia cuenta los fiados con sus productos y deja los
  // abonos aparte. El precio del catalogo reparte el valor de cada fiado
  // entre sus productos (el concepto no trae precios).
  const precios = new Map(catalog.map((s) => [normalizar(s.name), s.price]));
  const vendido = chopo ? vendidoDelDia(sales, fiados, precios) : null;

  const porPersona = propias
    ? team
        .map((person) => {
          const ventasDePersona = sales.filter((s) => s.staffId === person.id);
          if (chopo) {
            const suyo = vendidoDelDia(ventasDePersona, fiados.filter((f) => f.staffId === person.id), precios);
            return { ...person, total: suyo.total, count: suyo.movimientos, productos: suyo.productos };
          }
          return {
            ...person,
            total: ventasDePersona.reduce((sum, s) => sum + s.total, 0),
            count: ventasDePersona.length,
            // Cuanto vendio de cada producto, para saber en que se movio el dia.
            productos: agruparPorProducto(ventasDePersona),
          };
        })
        .filter((row) => row.count > 0)
    : [];

  // Cuanto se vendio de cada producto en total, para saber que se vende mas.
  const porProducto = vendido ? vendido.productos : agruparPorProducto(sales);
  const masVendido = porProducto[0] ?? null;

  const logo = logoUrl(user.slug, user.hasLogo, user.updatedAt);

  // Lo que el dueño tiene que saber antes de borrar: si la caja del dia ya se
  // cerro, si la venta dio un sello de fidelizacion, si ya hay entregas de
  // turno que la contaron. Solo para el dueño: es el unico que borra.
  const [selladas, cierres, entregas] = propias
    ? await Promise.all([
        db.loyaltyStamp.findMany({
          where: { userId: user.id, saleId: { in: sales.map((s) => s.id) } },
          select: { saleId: true },
        }),
        db.cashClosure.count({ where: { userId: user.id, day } }),
        esLavadero ? db.patioHandover.count({ where: { userId: user.id, day } }) : Promise.resolve(0),
      ])
    : [[], 0, 0];
  const conSello = new Set(selladas.map((x) => x.saleId));
  const avisoDeVenta = (s: (typeof sales)[number]) =>
    avisoBorrarVenta(
      {
        day: s.day,
        total: s.total,
        paymentMethod: s.paymentMethod,
        origin: s.origin,
        clientName: s.clientName,
        receiptSeq: s.receiptSeq,
        items: s.items,
        staff: s.staff ? { name: s.staff.name, commissionPct: s.staff.commissionPct } : null,
        washJob: s.washJob,
        conSello: conSello.has(s.id),
        conFacturaFallida: Boolean(s.electronicInvoice),
        orderLabel: s.order?.label ?? null,
        appointment: Boolean(s.appointmentId),
        parkingPlate: s.parkingTicket?.plate ?? null,
      },
      { currency: user.currency, cajaCerrada: cierres > 0, conEntregaDeTurno: entregas > 0 }
    );

  // La factura autorizada (DIAN o SRI), si el negocio la tiene activa.
  const facturacion = await configuracionFacturacion(user.id);
  // La version gratis no tiene factura autorizada y sus facturas llevan la marca.
  const completo = esPlanCompleto(user);
  const etiquetaImpuesto =
    TARIFAS[facturacion.country].find((t) => t.value === facturacion.taxKey)?.label ?? "Impuesto";
  // Para el encabezado de la factura: RUC/NIT, razon social y, en Ecuador, la
  // sucursal (el establecimiento del SRI; en Colombia ese concepto no aplica).
  const emisorFactura: EmisorFactura = {
    ruc: facturacion.taxId || null,
    razonSocial: facturacion.legalName || null,
    establecimiento: facturacion.country === "EC" ? facturacion.establishment || null : null,
  };

  // Los clientes guardados, para escogerlos al vender.
  const clientesGuardados = await db.customer.findMany({
    where: { userId: user.id },
    orderBy: { updatedAt: "desc" },
    take: 500,
    select: { id: true, name: true, phone: true },
  });

  const datosFiado = (f: (typeof fiados)[number]): InvoiceData => ({
    saleId: f.id,
    receiptSeq: f.receiptSeq,
    businessName: user.businessName,
    businessPhone: user.phone,
    businessAddress: user.address,
    logoUrl: logo,
    currency: user.currency,
    day: f.day,
    hora: nuevo ? horaDe(f.createdAt) : null,
    clientName: f.clientName,
    clientPhone: f.clientPhone,
    businessEmail: user.email,
    timezone: user.timezone,
    paymentMethod: "CREDITO",
    staffName: f.staff?.name ?? null,
    items: [{ name: f.concept, qty: 1, unitPrice: f.amount }],
    total: f.amount,
    notes: f.notes,
    marcaGratis: !completo,
  });

  const datosFactura = (s: (typeof sales)[number]): InvoiceData => ({
    saleId: s.id,
    receiptSeq: s.receiptSeq,
    businessName: user.businessName,
    businessPhone: user.phone,
    businessAddress: user.address,
    logoUrl: logo,
    currency: user.currency,
    day: s.day,
    hora: nuevo ? horaDe(s.createdAt) : null,
    clientName: s.clientName,
    // El telefono del cliente no queda guardado en la venta: solo se conoce
    // justo al terminar (ver NewSaleForm), asi que en el historial no sale.
    clientPhone: null,
    businessEmail: user.email,
    timezone: user.timezone,
    paymentMethod: s.paymentMethod,
    staffName: s.staff?.name ?? null,
    items: s.items.map((i) => ({
      name: i.variantLabel && !i.name.includes(i.variantLabel) ? i.name + " (" + i.variantLabel + ")" : i.name,
      qty: i.qty,
      unitPrice: i.unitPrice,
    })),
    total: s.total,
    notes: s.notes,
    marcaGratis: !completo,
  });

  return (
    <>
      <PageHeader title="Ventas" subtitle={prettyDay(day) + (propias ? "" : " · Solo se ven tus ventas")} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Link href={"/panel/ventas?d=" + addDays(day, -1)} className="btn-ghost btn-sm">
          Dia anterior
        </Link>
        <Link href="/panel/ventas" className="btn-ghost btn-sm">
          Hoy
        </Link>
        <Link href={"/panel/ventas?d=" + addDays(day, 1)} className="btn-ghost btn-sm">
          Dia siguiente
        </Link>
        <form className="ml-auto flex items-center gap-2" action="/panel/ventas">
          <input className="input max-w-[170px] py-1.5 text-sm" type="date" name="d" defaultValue={day} />
          <button className="btn-ghost btn-sm" type="submit">
            Ir
          </button>
        </form>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {vendido ? (
          <>
            <Stat
              label="Total vendido"
              value={money(vendido.total, user.currency)}
              hint={"Contado " + money(vendido.contado, user.currency) + " · Fiado " + money(vendido.fiado, user.currency)}
              tone="brand"
            />
            {porProducto.length > 0 && <MasVendidos productos={porProducto} />}
            {vendido.abonos > 0 && (
              <Stat
                label="Abonos cobrados"
                value={money(vendido.abonos, user.currency)}
                hint="De fiados: no suman al vendido, ya se contaron el día del fiado"
                tone="good"
              />
            )}
          </>
        ) : (
          <>
            <Stat label="Total vendido" value={money(summary.totalSales, user.currency)} tone="brand" />
            {masVendido && (
              <Stat label="Más vendido" value={masVendido.name} hint={masVendido.qty + " vendidos"} />
            )}
          </>
        )}
        {!soloTotalVendido(user.businessName) && (
          <>
            <Stat label="Ventas cerradas" value={String(summary.salesCount)} />
            <Stat
              label={isClothing ? "Prendas vendidas" : "Items vendidos"}
              value={String(summary.itemsSold)}
            />
            <Stat label="Ticket promedio" value={money(summary.ticketAverage, user.currency)} />
          </>
        )}
      </div>

      {porPersona.length > 1 && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {porPersona.map((person) => {
            const contenido = (
              <>
                <div className="flex items-center gap-2.5">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: person.color }}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-strong">{person.name}</p>
                    <p className="text-[11px] text-subtle">
                      {person.count} {esLavadero ? "carros lavados" : "ventas"}
                    </p>
                  </div>
                  <p className="text-sm font-bold text-brand-600">
                    {money(person.total, user.currency)}
                  </p>
                </div>
                {person.productos.length > 0 && (
                  <ul className="mt-2 space-y-0.5 border-t border-line pt-2">
                    {person.productos.map((p) => (
                      <li
                        key={p.name}
                        className="flex items-center justify-between gap-2 text-[11px] text-subtle"
                      >
                        <span className="min-w-0 truncate">{p.name}</span>
                        <span className="shrink-0 font-medium text-body">{p.qty}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {esLavadero && (
                  <p className="mt-2 border-t border-line pt-2 text-[11px] font-semibold text-brand-600">
                    Ver los carros que lavó →
                  </p>
                )}
              </>
            );
            return esLavadero ? (
              <Link
                key={person.id}
                href={"/panel/patio/lavador/" + person.id + (day !== today ? "?d=" + day : "")}
                className="card-tight block transition hover:bg-surface"
              >
                {contenido}
              </Link>
            ) : (
              <div key={person.id} className="card-tight">
                {contenido}
              </div>
            );
          })}
        </div>
      )}

      {porProducto.length > 0 && (
        <Card
          title="Ventas por producto"
          subtitle={chopo ? "Cuánto se vendió de cada uno en el día, de contado y fiado" : "Cuánto se vendió de cada uno hoy"}
          className="mt-5"
        >
          <ul className="space-y-1.5">
            {porProducto.map((p, i) => (
              <li
                key={p.name}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {i === 0 && (
                    <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand-700">
                      Más vendido
                    </span>
                  )}
                  <span className="truncate text-sm text-strong">{p.name}</span>
                </div>
                <div className="flex shrink-0 items-center gap-3 text-xs">
                  <span className="text-subtle">{p.qty} vendidos</span>
                  <span className="font-semibold text-strong">{money(p.total, user.currency)}</span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="mt-5 grid gap-4 lg:grid-cols-[420px_1fr] [&>*]:min-w-0">
        <Card
          title="Registrar una venta"
          subtitle={
            user.businessType === "BARBERIA"
              ? "Agrega los cortes que hiciste sin reserva"
              : isClothing
                ? "Elige la prenda, la talla y cobra"
                : "Venta directa sin abrir cuenta"
          }
        >
          {services.length === 0 && (
            <p className="mb-3 rounded-xl border border-warn-line bg-warn-soft px-3 py-2 text-xs text-warn">
              Aun no tienes {ITEM_NOUN[user.businessType].plural}.{" "}
              <Link href="/panel/catalogo" className="link">
                Crealos aqui
              </Link>
              .
            </p>
          )}
          <NewSaleForm
            services={services}
            ordenCategorias={await ordenDeCategorias(user.id)}
            filasOrden={ordenParaNegocio(user.businessName)}
            categoriasVisibles={categoriasVisiblesParaNegocio(user.businessName)}
            sinValorManual={soloTotalVendido(user.businessName)}
            claveOrden={"orden-ventas:" + user.id}
            currency={user.currency}
            ceros={cerosPara(user.businessType)}
            today={day}
            itemLabel={ITEM_NOUN[user.businessType].plural}
            team={team}
            defaultStaffId={me.id}
            staffLabel={isClothing ? "Quién vendió" : "Quién atendió"}
            etiquetaCredito={user.businessType === "LAVADERO" ? "Pendientes" : undefined}
            timezone={user.timezone}
            cuenta={me.id}
            esHoy={day === today}
            clientes={clientesGuardados}
            marcaGratis={!completo}
            esDueno={propias}
            ordenCompartido={chopo ? ordenCompartido : undefined}
            acomoda={acomoda}
            papelera={acomoda}
            conHora={nuevo}
            facturacion={
              completo && facturacion.enabled
                ? {
                    pais: facturacion.country,
                    entidad: datosPais(facturacion.country).entidad,
                    predeterminado: facturacion.defaultDocument,
                    etiquetaImpuesto,
                    emisor: emisorFactura,
                  }
                : null
            }
            negocio={{
              nombre: user.businessName,
              telefono: user.phone,
              direccion: user.address,
              correo: user.email,
              logoUrl: logo,
            }}
          />
        </Card>

        <Card title="Ventas del día" subtitle={sales.length + fiados.length + " movimientos"}>
          {sales.length + fiados.length === 0 ? (
            <Empty title="No hay ventas en este día" hint="Registra la primera venta a la izquierda." />
          ) : (
            <ul className="space-y-2">
              {/* Ventas y fiados van en una sola lista, mezclados por hora: asi
                  se ve el orden real en que pasaron, no las ventas primero y
                  los fiados aparte al final. */}
              {[
                ...sales.map((s) => ({ tipo: "venta" as const, cuando: s.createdAt, s })),
                ...fiados.map((f) => ({ tipo: "fiado" as const, cuando: f.createdAt, f })),
              ]
                .sort((a, b) => b.cuando.getTime() - a.cuando.getTime())
                .map((m) => {
                  if (m.tipo === "fiado") {
                    const f = m.f;
                    return (
                      <li key={"f-" + f.id} className="rounded-xl border border-line bg-surface p-3">
                        <p className="text-sm font-semibold text-strong">
                          {money(f.amount, user.currency)}
                          <span className="ml-2 rounded-full border border-warn-line bg-warn-soft px-2 py-0.5 text-[10px] uppercase tracking-wide text-warn">
                            {user.businessType === "LAVADERO" ? "Pendiente" : "Fiado"}
                          </span>
                        </p>
                        <p className="mt-1 text-xs text-body">{f.concept}</p>
                        <p className="mt-0.5 text-xs text-subtle">
                          {f.clientName} - {shortDay(f.day)}
                          {nuevo ? " · " + horaDe(f.createdAt) : ""}
                        </p>
                        {f.staff && (
                          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: f.staff.color }} />
                            {isClothing ? "Vendio " : "Atendio "}
                            {f.staff.name}
                          </p>
                        )}
                        <div className="mt-2 flex flex-wrap gap-2">
                          {nuevo && <VistaPreviaFactura data={datosFiado(f)} soloBluetooth={!propias} />}
                          <ImprimirVenta data={datosFiado(f)} soloBluetooth={!propias} />
                          {!esLavadero && (
                            <Link href={"/panel/cartera"} className="btn-ghost btn-sm">
                              Ver en Cuentas por cobrar
                            </Link>
                          )}
                          {/* En el lavadero Cuentas por cobrar viene apagado: el dueño lo borra aqui. */}
                          <FormSinSenal accion="deleteDebtAction" servidor={deleteDebtAction}>
                            <input type="hidden" name="id" value={f.id} />
                            <BotonBorrar
                              ariaLabel="Borrar"
                              className="btn-ghost btn-sm text-bad"
                              aviso={avisoBorrarPendiente(
                                { day: f.day, clientName: f.clientName, amount: f.amount, concept: f.concept, abonos: f._count.payments },
                                { currency: user.currency, etiqueta: esLavadero ? "Pendiente" : "Fiado" }
                              )}
                            >
                              <Icon name="trash" className="h-4 w-4" />
                              Borrar
                            </BotonBorrar>
                          </FormSinSenal>
                        </div>
                        {chopo && (
                          <AgregarDelInventario
                            tipo="fiado"
                            id={f.id}
                            productos={paraAgregar}
                            currency={user.currency}
                            ceros={cerosPara(user.businessType)}
                          />
                        )}
                      </li>
                    );
                  }

                  const s = m.s;
                  return (
                    <li key={"s-" + s.id} className="rounded-xl border border-line bg-surface p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-strong">
                            {money(s.total, user.currency)}
                            <span className="ml-2 rounded-full border border-line px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted">
                              {ORIGIN_LABEL[s.origin]}
                            </span>
                          </p>
                          <p className="mt-1 text-xs text-body">
                            {s.items
                              .map(
                                (i) =>
                                  i.qty +
                                  "x " +
                                  i.name +
                                  (i.variantLabel && !i.name.includes(i.variantLabel)
                                    ? " (" + i.variantLabel + ")"
                                    : "")
                              )
                              .join(", ") || "Venta"}
                          </p>
                          <p className="mt-0.5 text-xs text-subtle">
                            {s.clientName ?? "Mostrador"} - {shortDay(s.day)}
                            {nuevo ? " · " + horaDe(s.createdAt) : ""}
                            {s.notes ? " - " + s.notes : ""}
                          </p>
                          {s.staff && (
                            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: s.staff.color }}
                              />
                              {isClothing ? "Vendio " : "Atendio "}
                              {s.staff.name}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {!puedeHacer(me.role, "updateSalePaymentAction") && (
                            // Quien no puede cambiar el pago igual tiene que ver como se pago.
                            <span className="rounded-full border border-line px-2 py-1 text-xs text-muted">
                              {PAGO_VISTA[s.paymentMethod] ?? s.paymentMethod}
                            </span>
                          )}
                          <FormSinSenal accion="updateSalePaymentAction" servidor={updateSalePaymentAction} className="flex items-center gap-1">
                            <input type="hidden" name="id" value={s.id} />
                            <select
                              name="paymentMethod"
                              defaultValue={s.paymentMethod}
                              className="input w-36 py-1.5 text-xs"
                            >
                              <option value="EFECTIVO">Efectivo</option>
                              <option value="TARJETA">Tarjeta</option>
                              <option value="TRANSFERENCIA">Transferencia</option>
                              <option value="OTRO">Otro</option>
                            </select>
                            <SubmitButton className="btn-ghost btn-sm px-2" pendingText="...">
                              <Icon name="check" className="h-4 w-4" />
                            </SubmitButton>
                          </FormSinSenal>
                          {!(s.electronicInvoice && ["AUTORIZADA", "ENVIANDO"].includes(s.electronicInvoice.status)) && (
                          <FormSinSenal accion="deleteSaleAction" servidor={deleteSaleAction}>
                            <input type="hidden" name="id" value={s.id} />
                            <BotonBorrar ariaLabel="Borrar venta" aviso={avisoDeVenta(s)}>
                              <Icon name="trash" className="h-4 w-4" />
                            </BotonBorrar>
                          </FormSinSenal>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 flex flex-wrap gap-2">
                        <InvoiceActions
                          data={datosFactura(s)}
                          clientes={clientesGuardados}
                          soloBluetooth={!propias}
                        />
                        {nuevo && <VistaPreviaFactura data={datosFactura(s)} soloBluetooth={!propias} />}
                        <ImprimirVenta data={datosFactura(s)} soloBluetooth={!propias} />
                        <FacturaAutorizada
                          saleId={s.id}
                          pais={facturacion.country}
                          habilitada={completo && facturacion.enabled}
                          inicial={s.electronicInvoice ? facturaVista(s.electronicInvoice) : null}
                          base={datosFactura(s)}
                          etiquetaImpuesto={etiquetaImpuesto}
                          emisor={emisorFactura}
                          soloBluetooth={!propias}
                        />
                      </div>

                      <FormSinSenal accion="updateSaleAction" servidor={updateSaleAction} className="mt-2">
                        <input type="hidden" name="id" value={s.id} />
                        <details className="group">
                          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-semibold text-brand-600">
                            <Icon name="pencil" className="h-3.5 w-3.5" />
                            Editar
                          </summary>
                          <div className="mt-2 grid gap-2 sm:grid-cols-3">
                            <input
                              className="input py-1.5 text-xs"
                              name="clientName"
                              defaultValue={s.clientName ?? ""}
                              placeholder="Cliente"
                            />
                            <input
                              className="input py-1.5 text-xs"
                              type="date"
                              name="day"
                              defaultValue={s.day}
                            />
                            <input
                              className="input py-1.5 text-xs"
                              name="notes"
                              defaultValue={s.notes ?? ""}
                              placeholder="Nota (opcional)"
                            />
                          </div>
                          <p className="mt-1.5 text-[11px] text-subtle">
                            Para corregir lo que ya se vendió (no lo que falta agregar), borra esta venta y
                            regístrala de nuevo.
                          </p>
                          <SubmitButton className="btn-ghost btn-sm mt-1.5" pendingText="Guardando...">
                            Guardar cambios
                          </SubmitButton>
                        </details>
                      </FormSinSenal>

                      {!(s.electronicInvoice && ["AUTORIZADA", "ENVIANDO"].includes(s.electronicInvoice.status)) &&
                        (chopo ? (
                          <AgregarDelInventario
                            tipo="venta"
                            id={s.id}
                            productos={paraAgregar}
                            currency={user.currency}
                            ceros={cerosPara(user.businessType)}
                          />
                        ) : (
                          <AgregarItemVenta saleId={s.id} currency={user.currency} />
                        ))}
                    </li>
                  );
                })}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
