import { CloudOff } from "lucide-react";
import type { Dealer360Code } from "@/server/salesforce/dealer360";

// v1.120.0 (D-713): a friendly word when Salesforce can't be read (not
// connected, an outage, the API limit, the person's email not matched). The
// message is already plain words; nothing technical is shown.
const TITLE: Record<Dealer360Code, string> = {
  NO_ACCESS: "Salesforce data isn't available to you",
  NOT_CONNECTED: "Salesforce isn't connected",
  UNAVAILABLE: "Salesforce can't be read just now",
  NOT_FOUND: "Account not found",
  RATE_LIMITED: "Too many requests",
  NOT_MATCHED: "Your Salesforce user wasn't found",
};

export function Dealer360Problem({ code, message }: { code: Dealer360Code; message: string }) {
  return (
    <div role="alert" className="card flex flex-col items-start gap-2 px-5 py-5" data-testid="dealer360-problem">
      <p className="flex items-center gap-2 font-semibold">
        <CloudOff aria-hidden="true" className="h-5 w-5 text-ink-muted" />
        {TITLE[code]}
      </p>
      <p className="text-label text-ink-muted">{message}</p>
    </div>
  );
}
