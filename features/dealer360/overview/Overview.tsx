import Link from "next/link";
import {
  BadgeIndianRupee,
  CalendarRange,
  CheckCircle2,
  ExternalLink,
  Gauge,
  Mail,
  MapPin,
  Phone,
  Store,
  Target,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { Badge } from "@/features/ui/Display";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { displayValue, EMPTY } from "@/features/dealer360/format";
import { OverviewChart } from "@/features/dealer360/overview/OverviewChart";
import { Growth } from "@/features/dealer360/Growth";
import { fmtMt, fmtPct, fyName, overviewFigures } from "@/features/dealer360/performance/model";
import { formatDate, formatDateTime } from "@/lib/format/date";
import {
  ALL_DETAIL_FIELDS,
  type FieldKind,
} from "@/server/salesforce/dealer360-config";
import type { FieldValue } from "@/server/salesforce/dealer360-soql";
import {
  coordinatesOf,
  creditUsedPercent,
  googleMapsUrl,
  num,
  osmEmbedUrl,
} from "@/server/salesforce/dealer360-analysis";
import type { AccountDetail } from "@/server/salesforce/dealer360";

// v1.122.0 (D-720..D-727; owner's mockup, 23 Dec 2026): Dealer 360's account
// page as an analysis Overview. One tab only, so no tab bar (D-720). Every
// field of v1.120.0 stays reachable in "All details" at the bottom. Read-only:
// no New Order / New Visit / Actions. KYC is never fetched (D-709).
const KIND = new Map<string, FieldKind>(
  ALL_DETAIL_FIELDS.map((field) => [field.name, field.kind]),
);
const LABEL = new Map<string, string>(
  ALL_DETAIL_FIELDS.map((field) => [field.name, field.label]),
);
const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const plain = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const pct = (value: number) => `${plain.format(Math.round(value * 10) / 10)}%`;

type Values = Record<string, FieldValue>;
type Row = {
  name: string;
  label?: string;
  money?: boolean;
  href?: string | null;
  external?: boolean;
  badge?: boolean;
  node?: React.ReactNode;
};

function show(values: Values, row: Row): string {
  const value = values[row.name] ?? null;
  if (row.money && typeof value === "number") return rupees.format(value);
  return displayValue(value, KIND.get(row.name) ?? "text");
}

function Card({
  title,
  children,
  className = "",
  testid,
  aside,
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
  testid: string;
  aside?: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby={`${testid}-title`}
      className={`card min-w-0 px-4 py-4 sm:px-5 ${className}`}
      data-testid={testid}
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`${testid}-title`} className="text-subhead font-semibold">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Fields({
  values,
  rows,
  columns = 1,
}: {
  values: Values;
  rows: Row[];
  columns?: 1 | 2;
}) {
  return (
    <dl className={`grid content-start gap-x-6 ${columns === 2 ? "sm:grid-cols-2" : ""}`}>
      {rows.map((row) => {
        const text = show(values, row);
        return (
          <div
            key={row.name + (row.label ?? "")}
            className="flex min-w-0 items-baseline justify-between gap-3 border-b border-line py-2 last:border-b-0"
          >
            <dt className="min-w-0 text-label text-ink-muted">
              {row.label ?? LABEL.get(row.name) ?? row.name}
            </dt>
            <dd
              className={`min-w-0 max-w-[60%] shrink-0 text-right text-label font-medium [overflow-wrap:break-word] ${text === EMPTY ? "font-normal text-ink-faint" : ""}`}
            >
              {row.node ? (
                row.node
              ) : text !== EMPTY && row.href ? (
                row.external ? (
                  <a
                    href={row.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="link inline-flex items-center gap-1"
                  >
                    {text}
                    <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                    <span className="sr-only">
                      (opens Salesforce in a new tab)
                    </span>
                  </a>
                ) : (
                  <Link href={row.href} className="link">
                    {text}
                  </Link>
                )
              ) : text !== EMPTY && row.badge ? (
                <Badge tone={/^active$/i.test(text) ? "success" : "neutral"}>
                  {text}
                </Badge>
              ) : (
                text
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function OverviewHeader({
  account,
  actions,
}: {
  account: AccountDetail;
  actions: React.ReactNode;
}) {
  const v = account.values;
  const status = typeof v.Status__c === "string" ? v.Status__c : null;
  const category =
    typeof v.Customer_category__c === "string" ? v.Customer_category__c : null;
  const place = [v.City__c, v.State__c]
    .filter(
      (part): part is string => typeof part === "string" && part.trim() !== "",
    )
    .join(", ");
  const phone = typeof v.Phone === "string" ? v.Phone : null;
  const email = typeof v.Email__c === "string" ? v.Email__c : null;
  return (
    <div
      className="card mb-4 flex min-w-0 flex-col gap-4 px-4 py-4 sm:px-5 lg:flex-row lg:items-start lg:justify-between"
      data-tour="page-header"
      data-testid="dealer360-header"
    >
      <div className="flex min-w-0 gap-3">
        <span
          className="hidden h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-700 sm:inline-flex"
          aria-hidden="true"
        >
          <Store className="h-6 w-6" />
        </span>
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="min-w-0 text-page-title tracking-tight [overflow-wrap:anywhere]">
              {account.name}
            </h1>
            {status && (
              <Badge
                tone={status === "Active" ? "success" : "neutral"}
                icon={
                  status === "Active" ? (
                    <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                  ) : undefined
                }
              >
                {status}
              </Badge>
            )}
            {category && <Badge tone="primary">{category}</Badge>}
          </div>
          <p
            className="mt-1 text-label text-ink-muted [overflow-wrap:anywhere]"
            data-testid="dealer360-header-meta"
          >
            Customer Code:{" "}
            <span className="font-medium text-ink">
              {displayValue(v.Customer_Code__c ?? null, "text")}
            </span>
            <span aria-hidden="true" className="mx-2">
              |
            </span>
            Parent Account:{" "}
            {typeof v.ParentId === "string" && account.insights.links.parent ? (
              <Link
                href={account.insights.links.parent}
                className="link font-medium"
              >
                {v.ParentId}
              </Link>
            ) : (
              <span className="text-ink-faint">{EMPTY}</span>
            )}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {actions}
          </div>
        </div>
      </div>
      <ul
        className="grid min-w-0 gap-1.5 text-label lg:max-w-xs lg:shrink-0"
        aria-label="Contact and place"
        data-testid="dealer360-header-contact"
      >
        <li className="flex min-w-0 items-center gap-2">
          <Phone
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-ink-muted"
          />
          {phone ? (
            <a
              href={`tel:${phone.replace(/[^\d+]/g, "")}`}
              className="link inline-flex min-h-6 items-center"
            >
              {phone}
            </a>
          ) : (
            <span className="text-ink-faint">No phone</span>
          )}
        </li>
        <li className="flex min-w-0 items-center gap-2">
          <Mail
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-ink-muted"
          />
          {email ? (
            <a
              href={`mailto:${email}`}
              className="link inline-flex min-h-6 min-w-0 items-center [overflow-wrap:anywhere]"
            >
              {email}
            </a>
          ) : (
            <span className="text-ink-faint">No email</span>
          )}
        </li>
        <li className="flex min-w-0 items-center gap-2">
          <MapPin
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-ink-muted"
          />
          {place || <span className="text-ink-faint">No city</span>}
        </li>
      </ul>
    </div>
  );
}

// v1.126.0 (D-756; owner: "Current Year Target … Dealer_Target__c, Target__c
// … Current Year Actual … Total Line Items Quantity … Eligible Credit Limit
// and Ledger Balance from Account"): the six tiles, for the account selector's
// choice. Target / Actual / Achievement / Average monthly sales come from the
// Target vs Actual figures (quantity, MT); the two money tiles from the
// Account (the selected sub-account's own; under All, the accounts added up).
export function accountMoney(account: AccountDetail, field: "Eligible_Limit__c" | "Ledger_Balance__c"): { value: number | null; note: string | null } {
  const key = field === "Eligible_Limit__c" ? "eligibleLimit" : "ledgerBalance";
  const selection = account.selection;
  if (selection.account) return { value: selection.account[key], note: selection.account.name };
  const own = num(account.values[field]);
  if (selection.sub !== "all" || selection.options.length === 0) return { value: own, note: null };
  const all = [own, ...selection.options.map((item) => item[key])].filter((value): value is number => value !== null);
  return { value: all.length ? all.reduce((sum, value) => sum + value, 0) : null, note: `Added up over ${selection.options.length + 1} accounts` };
}

export function KpiRow({ account }: { account: AccountDetail }) {
  const figures = account.performance ? overviewFigures(account.performance.sales, account.performance.sss) : null;
  const r = (value: number | null) => (value === null ? EMPTY : rupees.format(value));
  const eligible = accountMoney(account, "Eligible_Limit__c");
  const ledger = accountMoney(account, "Ledger_Balance__c");
  const achieved = figures?.achievement ?? null;
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 min-[1760px]:grid-cols-6" data-testid="dealer360-kpis">
      <KpiTile icon={Target} tint="blue" label="Current Year Target" value={fmtMt(figures?.target)} testid="kpi-target">
        <p className="text-caption text-ink-muted">{figures ? fyName(figures.fy) : EMPTY} · Dealer Targets</p>
      </KpiTile>
      <KpiTile icon={TrendingUp} tint="blue" label="Current Year Actual" value={fmtMt(figures?.actual)} testid="kpi-actual">
        <p className="text-caption text-ink-muted">Invoiced quantity to date</p>
      </KpiTile>
      <KpiTile icon={Gauge} tint={achieved !== null && achieved >= 100 ? "green" : "blue"} label="Target Achievement" value={fmtPct(achieved)} testid="kpi-achievement">
        <p className={`text-caption ${achieved !== null && achieved >= 100 ? "font-medium text-success-600" : "text-ink-muted"}`} data-testid="kpi-achievement-note">
          {achieved === null ? "Needs a target and an actual" : achieved >= 100 ? "✓ Target met" : "Actual ÷ Target"}
        </p>
      </KpiTile>
      <KpiTile icon={CalendarRange} tint="blue" label="Current Year Avg Monthly Sales" value={fmtMt(figures?.averageMonthly)} testid="kpi-avg">
        <p className="text-caption text-ink-muted" data-testid="kpi-avg-note">
          {figures && figures.wholeMonths > 0 ? `Over ${figures.wholeMonths} whole month${figures.wholeMonths === 1 ? "" : "s"}` : "No whole month yet this year"}
        </p>
      </KpiTile>
      <KpiTile icon={BadgeIndianRupee} tint="blue" label="Eligible Credit Limit" value={r(eligible.value)} testid="kpi-eligible">
        {eligible.note && <p className="text-caption text-ink-muted">{eligible.note}</p>}
      </KpiTile>
      <KpiTile icon={Wallet} tint="blue" label="Ledger Balance" value={r(ledger.value)} testid="kpi-ledger">
        {ledger.note && <p className="text-caption text-ink-muted">{ledger.note}</p>}
      </KpiTile>
    </div>
  );
}

// v1.126.0 (D-755, D-758): Dealer Performance, quantity only: this year's
// Target and Actual by month with last year's Actual as a dashed line, and the
// year's figures beside it (no money).
export function PerformanceCard({ account }: { account: AccountDetail }) {
  const performance = account.performance;
  if (!performance) return null;
  const figures = overviewFigures(performance.sales, performance.sss);
  const thisFy = fyName(performance.sales.currentFy);
  const missing = performance.sales.sources.filter((source) => source.status !== "OK");
  return (
    <Card title="Dealer Performance" testid="dealer360-performance" className="md:col-span-2" aside={<span className="text-caption text-ink-muted">{thisFy} · quantity (MT)</span>}>
      <div className="grid gap-5 2xl:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0">
          {missing.length > 0 && (
            <p className="mb-2 text-caption text-ink-muted" data-testid="dealer360-monthly-missing">
              {missing.map((source) => (source.key === "targets" ? "Dealer Targets" : "Invoices")).join(" and ")}{" "}
              {missing.every((source) => source.status === "NOT_READABLE") ? "can't be read: Salesforce doesn't let ARS read them." : "couldn't be read from Salesforce just now. Try Refresh in a few minutes."}
            </p>
          )}
          <OverviewChart sales={performance.sales} />
        </div>
        <dl className="grid content-start" data-testid="dealer360-performance-figures">
          {[
            { label: "Previous Year Actual", value: fmtMt(figures.previousActual), testid: "d360-prev-actual" },
            { label: "Previous Year Avg Monthly Sales", value: fmtMt(figures.previousAverageMonthly), testid: "d360-prev-avg" },
            { label: "Current Month SSS", value: fmtMt(figures.thisMonthSss), testid: "d360-sss-this" },
            { label: "Previous Month SSS", value: fmtMt(figures.lastMonthSss), testid: "d360-sss-last" },
          ].map((item) => (
            <div key={item.label} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-line py-2" data-testid={item.testid}>
              <dt className="text-label text-ink-muted">{item.label}</dt>
              <dd className={`text-right text-label font-medium tabular-nums ${item.value === EMPTY ? "font-normal text-ink-faint" : ""}`}>{item.value}</dd>
            </div>
          ))}
          <div className="flex min-w-0 items-baseline justify-between gap-3 py-2">
            <dt className="text-label text-ink-muted">Year to Year Growth</dt>
            <dd className="text-right text-label">
              <Growth value={figures.growth} testid="dealer360-growth" />
              {figures.growth !== null && <span className="block text-caption text-ink-muted">vs the same months last year</span>}
            </dd>
          </div>
        </dl>
      </div>
      <p className="mt-2 text-caption text-ink-muted">SSS = secondary orders&apos; required quantity placed with the selected account(s).</p>
    </Card>
  );
}

export function CreditCard({ values }: { values: Values }) {
  const used = creditUsedPercent(
    num(values.Ledger_Balance__c),
    num(values.Credit_Limit__c),
  );
  return (
    <Card title="Credit & Order Position" testid="dealer360-credit">
      {used !== null && (
        <div className="mb-3" data-testid="dealer360-credit-used">
          <div className="mb-1 flex justify-between text-caption text-ink-muted">
            <span>Ledger balance of credit limit</span>
            <span className="font-medium text-ink">{pct(used)}</span>
          </div>
          <div
            className="h-2 overflow-hidden rounded-full bg-surface-muted"
            role="img"
            aria-label={`Ledger balance is ${pct(used)} of the credit limit`}
          >
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.min(100, used)}%`,
                background:
                  used > 100
                    ? "var(--color-error-600)"
                    : "var(--color-chart-1)",
              }}
            />
          </div>
          {used > 100 && (
            <p className="mt-1 text-caption font-medium text-danger-600">
              Over the credit limit
            </p>
          )}
        </div>
      )}
      <Fields
        values={values}
        rows={[
          { name: "Credit_Limit__c", money: true },
          { name: "Eligible_Limit__c", money: true },
          { name: "Previous_day_Ledger_balance__c", money: true },
          { name: "Ledger_Balance__c", money: true },
          { name: "Security_Deposit__c", money: true },
          { name: "Customer_Credit_Risk__c" },
          { name: "Non_Invoiced_DO_Final_Order_Amount__c", money: true },
          { name: "Pending_Order_Amount__c", money: true },
          { name: "DO_Invoice_Order_Amount__c", money: true },
          { name: "Non_Expired_CO_Total__c", money: true },
          { name: "Payment_Due_Date__c" },
        ]}
      />
    </Card>
  );
}

function MapCard({ values }: { values: Values }) {
  const point = coordinatesOf(
    values.Location__Latitude__s,
    values.Location__Longitude__s,
  );
  const warehouse = coordinatesOf(
    values.Warehouse_Location__Latitude__s,
    values.Warehouse_Location__Longitude__s,
  );
  const address = [
    values.Address_Line_1__c,
    values.Address_Line_2__c,
    values.Address_Line_3__c,
    values.Address_Line_4__c,
  ].filter(
    (part): part is string => typeof part === "string" && part.trim() !== "",
  );
  return (
    <Card
      title="Location & Address"
      testid="dealer360-location"
      className="md:col-span-2"
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0">
          {point ? (
            <>
              <iframe
                title="Map of the dealer's location (OpenStreetMap)"
                src={osmEmbedUrl(point)}
                loading="lazy"
                referrerPolicy="no-referrer"
                sandbox="allow-scripts allow-same-origin"
                className="h-56 w-full rounded-md border border-line"
                data-testid="dealer360-map"
              />
              <p className="mt-1 flex flex-wrap justify-between gap-2 text-caption text-ink-muted">
                <span>
                  ©{" "}
                  <a
                    href="https://www.openstreetmap.org/copyright"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="link"
                  >
                    OpenStreetMap
                  </a>{" "}
                  contributors
                </span>
                <span className="flex flex-wrap gap-3">
                  <a
                    href={googleMapsUrl(point)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="link inline-flex min-h-6 items-center gap-1"
                    data-testid="dealer360-google-maps"
                  >
                    Open in Google Maps
                    <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                  {warehouse && (
                    <a
                      href={googleMapsUrl(warehouse)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="link inline-flex min-h-6 items-center gap-1"
                      data-testid="dealer360-warehouse-maps"
                    >
                      Warehouse in Google Maps
                      <ExternalLink
                        aria-hidden="true"
                        className="h-3.5 w-3.5"
                      />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  )}
                </span>
              </p>
            </>
          ) : (
            <p
              className="flex h-full min-h-24 items-center justify-center rounded-md border border-dashed border-line px-4 text-center text-label text-ink-muted"
              data-testid="dealer360-no-map"
            >
              No location saved in Salesforce for this dealer, so there&apos;s
              no map.
            </p>
          )}
        </div>
        <div className="min-w-0">
          <p
            className="mb-2 text-label [overflow-wrap:anywhere]"
            data-testid="dealer360-address"
          >
            {address.length ? (
              address.join(", ")
            ) : (
              <span className="text-ink-faint">No address lines</span>
            )}
          </p>
          <Fields
            values={values}
            rows={[
              { name: "City__c" },
              { name: "District__c" },
              { name: "State__c" },
              { name: "Region__c" },
              { name: "Pincode__c" },
              { name: "Billing_Address__c" },
              { name: "Shipping_Address__c" },
              { name: "Last_Delivery_Address__c" },
              {
                name: "Warehouse_Location__Latitude__s",
                label: "Warehouse location",
                node: warehouse ? (
                  `${warehouse.lat.toFixed(5)}, ${warehouse.lon.toFixed(5)}`
                ) : (
                  <span className="font-normal text-ink-faint">{EMPTY}</span>
                ),
              },
            ]}
          />
        </div>
      </div>
    </Card>
  );
}

export function ActivityCard({ account }: { account: AccountDetail }) {
  const { source, events } = account.insights.activity;
  return (
    <Card
      title="Recent Activity"
      testid="dealer360-activity"
      className="xl:col-span-2"
      aside={
        <span className="text-caption text-ink-muted">
          {source === "HISTORY"
            ? "Salesforce field history"
            : "From the account's dates"}
        </span>
      }
    >
      {events.length === 0 ? (
        <p className="text-label text-ink-muted">Nothing recorded yet.</p>
      ) : (
        <ol
          className="relative space-y-3 border-l border-line pl-4"
          data-source={source}
        >
          {events.map((event, index) => (
            <li key={`${event.title}-${index}`} className="relative">
              <span
                aria-hidden="true"
                className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-surface"
                style={{ background: "var(--color-chart-1)" }}
              />
              <p className="text-label font-medium">{event.title}</p>
              {event.detail && (
                <p className="text-caption text-ink-muted [overflow-wrap:anywhere]">
                  {event.detail}
                </p>
              )}
              <p className="text-caption text-ink-muted">
                {event.at ? (
                  <time dateTime={event.at}>
                    {formatDateTime(event.at) || formatDate(event.at)}
                  </time>
                ) : (
                  "Date not recorded"
                )}
              </p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

// v1.126.0 (D-757; owner: "Remove this" Account Profile; "Change the Name as
// Assigned Sales Executive and Assigned MDE/BD … not the Employee Code";
// Contact and Recent Activity moved to All Details): the Overview's cards.
export function OverviewCards({ account }: { account: AccountDetail }) {
  const v = account.values;
  return (
    <div className="mb-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="dealer360-overview">
      <PerformanceCard account={account} />
      <CreditCard values={v} />
      <Card title="Business Potential" testid="dealer360-business">
        <Fields
          values={v}
          rows={[
            { name: "Overall_Business_Experience__c" },
            { name: "Other_Business__c" },
            { name: "ARS_Share__c", node: typeof v.ARS_Share__c === "number" ? pct(v.ARS_Share__c) : undefined },
            { name: "Other_Business_Share__c", node: typeof v.Other_Business_Share__c === "number" ? pct(v.Other_Business_Share__c) : undefined },
            { name: "No_of_Years_with_ARS__c" },
            { name: "Dealing_Brands_in_TMT__c" },
            { name: "Overall_Potential__c" },
          ]}
        />
      </Card>
      <AssignedCard account={account} />
      <MapCard values={v} />
    </div>
  );
}

export function AssignedCard({ account }: { account: AccountDetail }) {
  const people = [
    { key: "sales", label: "Assigned Sales Executive", person: account.assigned.sales },
    { key: "mde", label: "Assigned MDE/BD", person: account.assigned.mde },
  ];
  return (
    <Card title="Assigned Team" testid="dealer360-team">
      <dl className="grid content-start">
        {people.map(({ key, label, person }) => (
          <div key={key} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-line py-2 last:border-b-0" data-testid={`dealer360-assigned-${key}`}>
            <dt className="text-label text-ink-muted">{label}</dt>
            <dd className="min-w-0 max-w-[60%] text-right text-label font-medium [overflow-wrap:break-word]">
              {!person.assigned ? (
                <span className="font-normal text-ink-faint">Not assigned</span>
              ) : !person.name ? (
                <span className="font-normal text-ink-faint" title="The Executive record's name can't be read">
                  Name not available
                </span>
              ) : person.url ? (
                <a href={person.url} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1">
                  {person.name}
                  <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                  <span className="sr-only">(opens Salesforce in a new tab)</span>
                </a>
              ) : (
                person.name
              )}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

// v1.126.0 (D-757): on the All Details tab.
export function ContactCard({ account }: { account: AccountDetail }) {
  const v = account.values;
  return (
    <Card title="Contact" testid="dealer360-contact">
        <dl className="grid gap-2 text-label">
          <div className="flex items-center justify-between gap-3">
            <dt className="flex items-center gap-2 text-ink-muted">
              <Mail aria-hidden="true" className="h-4 w-4" />
              Email
            </dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">
              {typeof v.Email__c === "string" ? (
                <a
                  href={`mailto:${v.Email__c}`}
                  className="link inline-flex min-h-6 items-center"
                >
                  {v.Email__c}
                </a>
              ) : (
                <span className="text-ink-faint">{EMPTY}</span>
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="flex items-center gap-2 text-ink-muted">
              <Phone aria-hidden="true" className="h-4 w-4" />
              Phone
            </dt>
            <dd>
              {typeof v.Phone === "string" ? (
                <a
                  href={`tel:${v.Phone.replace(/[^\d+]/g, "")}`}
                  className="link inline-flex min-h-6 items-center"
                >
                  {v.Phone}
                </a>
              ) : (
                <span className="text-ink-faint">{EMPTY}</span>
              )}
            </dd>
          </div>
        </dl>
      </Card>
  );
}
