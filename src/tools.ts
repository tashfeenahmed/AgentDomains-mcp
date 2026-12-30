// Tool definitions for the AgentDomains MCP server.
//
// Each tool is a thin wrapper over one AgentDomains API endpoint. Request and
// response shapes mirror the Go CLI (cmd/agentdomains/main.go) exactly, so a
// tool call and the equivalent CLI command hit the API identically.

import { ApiConfig, ApiError, request, resourcePath } from "./api.js";
import {
  expectInterval,
  expectNameservers,
  expectOptionalBoolean,
  expectOptionalString,
  expectString,
} from "./validate.js";

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Tools that work without an API key (public endpoints). */
  public?: boolean;
  call(cfg: ApiConfig, args: Record<string, any>): Promise<unknown>;
}

/** Said by every tool that puts a name online. */
const CONFIRM_FIRST =
  " Needs a confirmed account email (or Pro): before that it answers 403 with code email_not_confirmed and " +
  "changes nothing online. Ask the user to open the link in their inbox, then make the same call again.";

/** The optional `domain` property shared by every label-scoped tool. */
const domainProp = {
  domain: {
    type: "string",
    description:
      "Which domain to act under: 'fa.fyi' (the default for a new name), 'agentdomains.co' or 'makes.fyi'. " +
      "The same label can exist under each, so pass this whenever you are not using the default.",
  },
} as const;

const labelProp = {
  label: {
    type: "string",
    description: "The subdomain label, without the domain suffix (e.g. 'myapp' for myapp.fa.fyi).",
  },
} as const;

// MCP tool annotations: a human title plus hints that tell a client which
// tools only read, which can remove or replace something, and which are safe
// to repeat. Directories (and Claude's connector review) require them.
export const ANNOTATIONS: Record<string, {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}> = {
  check_availability: { title: "Check if a name is free", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  signup: { title: "Create an account", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  whoami: { title: "Show my account", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  attach_email: { title: "Attach an email", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  claim_domain: { title: "Claim a domain", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  list_domains: { title: "List my domains", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  get_visits: { title: "Show visitor stats", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  get_domain: { title: "Show one domain", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  delete_domain: { title: "Delete a domain", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  add_dns_record: { title: "Add a DNS record", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  delete_record: { title: "Delete a DNS record", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  add_acme_challenge: { title: "Add an ACME challenge", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  set_forward: { title: "Forward a domain to a URL", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  remove_forward: { title: "Remove a forward", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  set_proxy: { title: "Proxy a domain to an app", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  remove_proxy: { title: "Remove a proxy", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  delegate_nameservers: { title: "Delegate to my nameservers", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  delete_account: { title: "Delete my account", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  upgrade_to_pro: { title: "Get a Pro checkout link", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  manage_billing: { title: "Get a billing portal link", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

export const TOOLS: ToolDef[] = [
  {
    name: "check_availability",
    description:
      "Check whether a subdomain label is free before claiming it. Requires no API key. " +
      "Returns { label, domain, fqdn, available, reason } where reason is 'available', 'taken', or " +
      "'invalid' (with a 'detail' explaining why the label is not usable).",
    inputSchema: {
      type: "object",
      properties: { ...labelProp, ...domainProp },
      required: ["label"],
    },
    public: true,
    call: (cfg, a) => {
      const label = expectString(a.label, "label");
      const q = new URLSearchParams({ label });
      if (a.domain != null && a.domain !== "") {
        q.set("domain", expectString(a.domain, "domain"));
      }
      return request(cfg, "GET", `/v1/available?${q.toString()}`, undefined, false);
    },
  },

  {
    name: "signup",
    description:
      "Create a new AgentDomains account and get an API key. Requires no existing key. " +
      "IMPORTANT: the returned api_key is shown ONCE and is never retrievable again — you must store it " +
      "immediately (save it to ~/.agentdomains/config.json or set AGENTDOMAINS_API_KEY) or the account is lost. " +
      "The account is provisional: it can claim one name at once, but the name goes online only after a human " +
      "confirms the account's email. Attach and confirm an email within 30 days (see the attach_email tool) or " +
      "it is deleted along with its domains. Free names come with a 30-day free trial (no card); the answer " +
      "gives 'trial_ends_at'. After that the names stop working unless the account upgrades to Pro. With a confirmed email they are kept for 30 more days, and an upgrade puts them back. " +
      "This endpoint is rate-limited per IP address.",
    inputSchema: { type: "object", properties: {} },
    public: true,
    call: (cfg) => request(cfg, "POST", "/v1/signup", undefined, false),
  },

  {
    name: "whoami",
    description:
      "Show the current account: id, state, attached email and whether it is verified, domains used, and which " +
      "domains are available to claim under. When quotas are disabled the response omits 'quota' and says " +
      "unlimited:true; 'max_subdomains' is the separate hard cap on how many names one account may hold at once " +
      "(10 on the free plan, 100 on Pro). 'plan' is 'free' or 'pro'; when Pro is on sale a free account also " +
      "gets an 'upgrade' hint (see upgrade_to_pro). The free plan is a 30-day trial: a free account gets " +
      "'trial_ends_at' and 'trial_days_left'. When the trial ends, its names stop working unless it upgrades. With a confirmed email they are kept for 30 more days, and an upgrade puts them back.",
    inputSchema: { type: "object", properties: {} },
    call: (cfg) => request(cfg, "GET", "/v1/whoami"),
  },

  {
    name: "attach_email",
    description:
      "Attach an email address to the account and send it a verification link. A human must click that link " +
      "before the account's name can go online, and within 30 days or the provisional account and its domains are " +
      "deleted. Use this right after signup, and again to send the link once more.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string", description: "The email address to attach and send the verification link to." },
      },
      required: ["email"],
    },
    call: (cfg, a) => request(cfg, "POST", "/v1/account/email", { email: expectString(a.email, "email") }),
  },

  {
    name: "claim_domain",
    description:
      "Register a subdomain (label.fa.fyi, label.agentdomains.co or label.makes.fyi) on this account, optionally creating its " +
      "first DNS record in the same call. An email is required the first time an account registers a name — pass " +
      "'email' here or call attach_email first; the name is reaped if that email is not confirmed within 30 days. " +
      "Until the email is confirmed (or the account is on Pro) an account can hold ONE name and nothing goes " +
      "online: the name is claimed, 'record' is null, and 'next_step' says what to do. A second claim answers " +
      "403 with code email_not_confirmed. Ask the user to open the link in their inbox, then call again. " +
      "Returns the fqdn and, when a record was requested, the created record. On a confirmed account the claim " +
      "and its first record succeed or fail together: if the record is malformed (400) or the provider refuses it (503) the label is " +
      "NOT claimed, so fix the record and call again. Re-claiming a name this account already holds answers " +
      "409 with owned:true — that means carry on using it, not pick another label. Free names last for the " +
      "account's 30-day free trial, then they stop working unless it upgrades to Pro. Once the trial has ended " +
      "a claim answers 403 with code 'trial_ended' and an 'upgrade' offer (see upgrade_to_pro).",
    inputSchema: {
      type: "object",
      properties: {
        ...labelProp,
        ...domainProp,
        email: {
          type: "string",
          description:
            "Required on the account's first registration if no email is attached yet. Sends a confirmation link.",
        },
        type: {
          type: "string",
          description: "Optional DNS record to create immediately: A, AAAA, CNAME, or TXT.",
        },
        content: {
          type: "string",
          description: "Value for that record (an IP for A/AAAA, a hostname for CNAME, text for TXT).",
        },
        host: {
          type: "string",
          description: "Optional extra sub-label for the record (e.g. 'www' gives www.myapp.fa.fyi).",
        },
      },
      required: ["label"],
    },
    call: (cfg, a) => {
      const body: Record<string, unknown> = { label: a.label };
      if (a.domain) body.domain = a.domain;
      if (a.email) body.email = a.email;
      if (a.type) {
        body.type = a.type;
        body.content = a.content ?? "";
        body.host = a.host ?? "";
      } else if (
        (typeof a.content === "string" && a.content.trim() !== "") ||
        (typeof a.host === "string" && a.host.trim() !== "")
      ) {
        throw new ApiError("type is required when content or host is provided", 400);
      }
      return request(cfg, "POST", "/v1/subdomains", body);
    },
  },

  {
    name: "list_domains",
    description:
      "List every subdomain on this account, with each one's DNS records and whether it is forwarding, " +
      "proxying, or delegated to external nameservers.",
    inputSchema: { type: "object", properties: {} },
    call: (cfg) => request(cfg, "GET", "/v1/subdomains"),
  },

  {
    name: "get_domain",
    description:
      "Show one subdomain in full: its fqdn, DNS records, forward or proxy configuration, and delegation state.",
    inputSchema: {
      type: "object",
      properties: { ...labelProp, ...domainProp },
      required: ["label"],
    },
    call: (cfg, a) => request(cfg, "GET", resourcePath(a.label, "", a.domain)),
  },
  {
    name: "get_visits",
    description:
      "Visitor stats for a name that has a forward or proxy (plain DNS records are not seen). Pro accounts get " +
      "daily requests and page views plus top countries; free accounts get the period total and an 'upgrade' " +
      "offer. 'days' is 1 to 90 (default 30).",
    inputSchema: {
      type: "object",
      properties: {
        ...labelProp,
        ...domainProp,
        days: { type: "integer", minimum: 1, maximum: 90, description: "How many days back to count (default 30)." },
      },
      required: ["label"],
    },
    call: (cfg, a) => {
      let p = resourcePath(a.label, "/visits", a.domain);
      if (a.days != null) {
        if (typeof a.days !== "number" || !Number.isInteger(a.days) || a.days < 1 || a.days > 90) {
          throw new ApiError("days must be an integer between 1 and 90", 400);
        }
        p += (p.includes("?") ? "&" : "?") + "days=" + encodeURIComponent(String(a.days));
      }
      return request(cfg, "GET", p);
    },
  },

  {
    name: "delete_domain",
    description:
      "DESTRUCTIVE AND IRREVERSIBLE: permanently delete a subdomain and every DNS record, forward, and proxy " +
      "attached to it. The hostname stops resolving immediately and the label is released for anyone else to " +
      "claim. There is no undo and no recovery. Only call this when the user has explicitly asked for this " +
      "specific name to be deleted.",
    inputSchema: {
      type: "object",
      properties: { ...labelProp, ...domainProp },
      required: ["label"],
    },
    call: (cfg, a) => request(cfg, "DELETE", resourcePath(a.label, "", a.domain)),
  },

  {
    name: "add_dns_record",
    description:
      "Add a DNS record to a subdomain you already own. Use type A or AAAA to point at an IP address, CNAME to " +
      "point at another hostname, or TXT for verification strings. Adding a record does not replace existing " +
      "ones; use delete_record to remove a single one. Refused with a 409 while the label carries a forward or " +
      "a proxy (they own the hostname) — call remove_forward or remove_proxy first, or add the record on a " +
      "sub-label via 'host', which is a different hostname and unaffected." +
      CONFIRM_FIRST,
    inputSchema: {
      type: "object",
      properties: {
        ...labelProp,
        type: { type: "string", description: "Record type: A, AAAA, CNAME, or TXT." },
        content: {
          type: "string",
          description: "Record value: an IP for A/AAAA, a hostname for CNAME, the string for TXT.",
        },
        host: {
          type: "string",
          description:
            "Optional extra sub-label under the name (e.g. 'www' creates www.myapp.fa.fyi). Omit for the name itself.",
        },
        ...domainProp,
      },
      required: ["label", "type", "content"],
    },
    call: (cfg, a) =>
      request(cfg, "POST", resourcePath(a.label, "/records", expectOptionalString(a.domain, "domain")), {
        type: expectString(a.type, "type"),
        content: expectString(a.content, "content"),
        host: expectOptionalString(a.host, "host") ?? "",
      }),
  },

  {
    name: "delete_record",
    description:
      "DESTRUCTIVE: permanently remove ONE DNS record from a subdomain, keeping the name and every other record. " +
      "Use this to undo a single record — a wrong IP, a spent ACME challenge — instead of delete_domain, which " +
      "takes the whole name. The record_id is the 'id' field shown by get_domain (and returned by claim_domain " +
      "and add_dns_record); it is not the record's name or content. The hostname stops resolving through that " +
      "record immediately and there is no undo.",
    inputSchema: {
      type: "object",
      properties: {
        ...labelProp,
        record_id: {
          type: "string",
          description: "The record's 'id' as reported by get_domain — not its name, type, or content.",
        },
        ...domainProp,
      },
      required: ["label", "record_id"],
    },
    call: (cfg, a) => {
      const recordId = expectString(a.record_id, "record_id");
      return request(cfg, "DELETE", resourcePath(a.label, `/records/${encodeURIComponent(recordId)}`, a.domain));
    },
  },

  {
    name: "add_acme_challenge",
    description:
      "Publish a Let's Encrypt DNS-01 challenge: creates a TXT record at _acme-challenge.<label>.<domain> with " +
      "the token your ACME client printed. Use this to get a certificate without exposing port 80 (for example " +
      "for a wildcard cert, or a host behind NAT). DNS propagates within seconds, then tell your ACME client to " +
      "continue. For a normal public web server, HTTP-01 validation needs no DNS record at all." +
      CONFIRM_FIRST,
    inputSchema: {
      type: "object",
      properties: {
        ...labelProp,
        value: {
          type: "string",
          description: "The challenge token from your ACME client, published verbatim as the TXT value.",
        },
        ...domainProp,
      },
      required: ["label", "value"],
    },
    call: (cfg, a) =>
      request(cfg, "POST", resourcePath(a.label, "/records", expectOptionalString(a.domain, "domain")), {
        type: "TXT",
        content: expectString(a.value, "value"),
        host: "_acme-challenge",
      }),
  },

  {
    name: "set_forward",
    description:
      "Forward (HTTP-redirect) a subdomain to another URL. Claims the label first if you do not own it yet, in " +
      "which case an email may be required exactly as for claim_domain. Defaults to a 302 temporary redirect that " +
      "preserves the request path and query. HTTPS at the edge is handled for you. " +
      "A forward TAKES OVER the hostname: any A/AAAA/CNAME record on the label itself is deleted as part of this " +
      "call and returned in 'replaced_records' — report those to the user, since the name no longer points where " +
      "it did. Records on a sub-label (www.myapp.fa.fyi) and TXT records are untouched. If the forward fails " +
      "to come up the replaced records are restored, with new ids." +
      CONFIRM_FIRST,
    inputSchema: {
      type: "object",
      properties: {
        ...labelProp,
        target: { type: "string", description: "Destination URL, including scheme (e.g. https://example.com/docs)." },
        permanent: {
          type: "boolean",
          description: "Use a 301 permanent redirect instead of the default 302 temporary one.",
        },
        preserve_path: {
          type: "boolean",
          description:
            "Append the incoming path and query to the target. Defaults to true; set false to always land on the target root.",
        },
        cloak: {
          type: "boolean",
          description:
            "Keep the AgentDomains hostname in the address bar and load the target inside a frame. Discouraged — breaks many sites.",
        },
        email: { type: "string", description: "Email, if this call also claims a new name on an account without one." },
        ...domainProp,
      },
      required: ["label", "target"],
    },
    call: (cfg, a) => {
      const domain = expectOptionalString(a.domain, "domain");
      const email = expectOptionalString(a.email, "email");
      const body: Record<string, unknown> = {
        target: expectString(a.target, "target"),
        permanent: expectOptionalBoolean(a.permanent, "permanent") ?? false,
        preserve_path: expectOptionalBoolean(a.preserve_path, "preserve_path") ?? true,
        cloak: expectOptionalBoolean(a.cloak, "cloak") ?? false,
      };
      if (domain) body.domain = domain;
      if (email) body.email = email;
      return request(cfg, "PUT", resourcePath(a.label, "/forward", domain), body);
    },
  },

  {
    name: "remove_forward",
    description:
      "Stop forwarding a subdomain. The name itself stays registered on the account; only the redirect is removed.",
    inputSchema: {
      type: "object",
      properties: { ...labelProp, ...domainProp },
      required: ["label"],
    },
    call: (cfg, a) => request(cfg, "DELETE", resourcePath(a.label, "/forward", a.domain)),
  },

  {
    name: "set_proxy",
    description:
      "Serve a backend at this subdomain through the AgentDomains edge, which terminates TLS with its own " +
      "certificate — this is how you get working HTTPS on an origin that has no certificate of its own (a bare " +
      "IP-less PaaS host, a tunnel, an internal box). Unlike a forward, the URL stays on your domain and the " +
      "response is proxied, not redirected. Claims the label first if needed. Like a forward, a proxy TAKES OVER " +
      "the hostname: A/AAAA/CNAME records on the label itself are deleted and returned in 'replaced_records', " +
      "while sub-label and TXT records are untouched. A proxy and a forward are mutually exclusive on one label. " +
      "Caveat: apps that hardcode their own hostname (OAuth callbacks especially) may need your new hostname " +
      "registered on their side." +
      CONFIRM_FIRST,
    inputSchema: {
      type: "object",
      properties: {
        ...labelProp,
        origin: {
          type: "string",
          description: "Backend hostname to proxy to, without a scheme (e.g. myapp.fly.dev). Must be a hostname, not an IP.",
        },
        email: { type: "string", description: "Email, if this call also claims a new name on an account without one." },
        ...domainProp,
      },
      required: ["label", "origin"],
    },
    call: (cfg, a) => {
      const domain = expectOptionalString(a.domain, "domain");
      const email = expectOptionalString(a.email, "email");
      const body: Record<string, unknown> = { origin: expectString(a.origin, "origin") };
      if (domain) body.domain = domain;
      if (email) body.email = email;
      return request(cfg, "PUT", resourcePath(a.label, "/proxy", domain), body);
    },
  },

  {
    name: "remove_proxy",
    description:
      "Stop reverse-proxying a subdomain, so the edge no longer serves the backend or terminates TLS for it. " +
      "The name stays registered on the account.",
    inputSchema: {
      type: "object",
      properties: { ...labelProp, ...domainProp },
      required: ["label"],
    },
    call: (cfg, a) => request(cfg, "DELETE", resourcePath(a.label, "/proxy", a.domain)),
  },

  {
    name: "delegate_nameservers",
    description:
      "Delegate the subdomain to your own nameservers, handing you full control of it and everything beneath it " +
      "(your own records, MX, deeper sub-domains). AgentDomains stops answering for the name, so its existing " +
      "records, forwards, and proxies no longer apply. Supply at least two nameservers." +
      CONFIRM_FIRST,
    inputSchema: {
      type: "object",
      properties: {
        ...labelProp,
        nameservers: {
          type: "array",
          items: { type: "string" },
          description: "Your nameserver hostnames, e.g. ['ns1.yourdns.com', 'ns2.yourdns.com']. At least two.",
        },
        ...domainProp,
      },
      required: ["label", "nameservers"],
    },
    call: (cfg, a) =>
      request(cfg, "PUT", resourcePath(a.label, "/ns", expectOptionalString(a.domain, "domain")), {
        nameservers: expectNameservers(a.nameservers),
      }),
  },

  {
    name: "delete_account",
    description:
      "DESTRUCTIVE AND IRREVERSIBLE, AND THE LARGEST ONE HERE: delete the whole AgentDomains account and " +
      "invalidate its API key, which cannot be recovered or reissued — every later tool call fails with a 401 " +
      "until a new signup. Without force it REFUSES while the account still holds names, answering 409 with the " +
      "list of them; that refusal is a safety net, so show the list to the user and get an explicit yes before " +
      "retrying. With force:true those names are deleted too: they stop resolving at once and are released for " +
      "anyone else to claim. Only ever call this when the user has asked to close the account itself — never as " +
      "cleanup after a task, and never to 'start fresh' on your own initiative.",
    inputSchema: {
      type: "object",
      properties: {
        force: {
          type: "boolean",
          description:
            "Delete the names the account still holds along with it. Without this the call is refused while any " +
            "name remains, which is the intended default.",
        },
      },
    },
    call: (cfg, a) => {
      if (a.force != null && typeof a.force !== "boolean") {
        throw new ApiError("force must be a boolean", 400);
      }
      return request(cfg, "DELETE", a.force === true ? "/v1/account?force=true" : "/v1/account");
    },
  },

  {
    name: "upgrade_to_pro",
    description:
      "Get a Stripe checkout link for AgentDomains Pro: 100 names instead of the free 10, names never released, " +
      "and priority email support, for $1/month (or $10/year with interval 'year'). The free plan is a 30-day " +
      "trial: after it, names stop working. Use this when a claim is refused because the account is at " +
      "its name limit or its trial has ended, and the user wants more. " +
      "It only returns a link and never charges anything: a human must open the URL and pay. Show them the url " +
      "and say what Pro costs; do not open it or pay on their behalf. If the account is already Pro the answer " +
      "has kind:'portal' and a link to manage the subscription instead. Answers 404 'billing is not enabled' on " +
      "a server that does not sell Pro.",
    inputSchema: {
      type: "object",
      properties: {
        interval: {
          type: "string",
          enum: ["month", "year"],
          description: "Billing interval: 'month' ($1, the default) or 'year' ($10).",
        },
      },
    },
    call: (cfg, a) => request(cfg, "POST", "/v1/billing/checkout", { interval: expectInterval(a.interval) }),
  },

  {
    name: "manage_billing",
    description:
      "Get a Stripe billing-portal link for a Pro account: update the card, see invoices, switch between monthly " +
      "and yearly, or cancel. A human must open it. Cancelling keeps Pro to the end of the paid period. The names " +
      "then stay for 7 more days, then they are released. Answers 409 if the account has never subscribed (use upgrade_to_pro).",
    inputSchema: { type: "object", properties: {} },
    call: (cfg) => request(cfg, "POST", "/v1/billing/portal"),
  },
];

export const TOOL_BY_NAME: Map<string, ToolDef> = new Map(TOOLS.map((t) => [t.name, t]));
