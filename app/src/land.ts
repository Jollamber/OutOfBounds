/** Works out what the map layers say about one spot, and where they disagree. */

export type LandKind = "federal" | "state" | "local" | "section16" | "wma" | "wma_private" | "wma_limited";

export interface Land {
  kind: LandKind;
  name: string;
  detail: string;
  src: string;
}

export interface Parcel {
  owner: string;
  cls: "federal" | "state" | "school" | "local" | "tribal" | "other" | "unknown";
  addr1: string;
  addr2: string;
  city: string;
  site: string;
  parcel: string;
  acres: number;
  tax_acres: number;
  legal: string;
  deed: string;
  deed_date: string;
  str: string;
  tax_year: string;
}

export interface Status {
  tone: LandKind | "private" | "warning";
  title: string;
  body: string;
}

const ACCESS: Record<string, string> = {
  open: "Listed as open to the public. Check season dates and unit rules before hunting.",
  restricted: "Public access is restricted. Check with the managing agency.",
  closed: "Listed as closed to the public.",
  unknown: "Public access is not recorded. Check with the managing agency.",
};

export function landStatus(land: Land[], parcels: Parcel[]): Status[] {
  const find = (kind: LandKind) => land.find((l) => l.kind === kind);
  const out: Status[] = [];
  const inholding = find("wma_private");
  const limited = find("wma_limited");
  // Outlines of the wider area also cover its private and closed parts. Only the
  // stricter record should speak for those spots.
  const wma = inholding || limited ? undefined : find("wma");
  const agency = inholding ? undefined : (find("federal") ?? find("state"));
  const local = find("local");
  const section16 = find("section16");
  const publicOwner = parcels.some((p) => p.cls === "federal" || p.cls === "state");
  const privateOwner = parcels.length > 0 && parcels.every((p) => p.cls === "other");

  if (inholding) {
    out.push({
      tone: "wma_private",
      title: `Private land inside ${inholding.name}`,
      body: "The state marks this as privately owned. You need the owner's permission.",
    });
  }
  if (limited) {
    out.push({
      tone: "wma_limited",
      title: `${limited.name}: ${limited.detail}`,
      body: "Hunting is closed or limited here. Check this area's own rules before you go.",
    });
  }
  if (agency) {
    const body = limited ? "Public land, but the limit above applies." : (ACCESS[agency.detail] ?? ACCESS.unknown);
    out.push({ tone: agency.kind, title: agency.name, body });
  }
  if (wma) {
    out.push({
      tone: "wma",
      title: wma.detail ? `${wma.name}: ${wma.detail.toLowerCase()}` : wma.name,
      body: "WMA rules and permits apply on top of the statewide season.",
    });
  }
  if (section16) {
    out.push({
      tone: "section16",
      title: section16.name,
      body: wma
        ? `Usually leased and not public, but the state includes this spot in ${wma.name}. Confirm before you hunt.`
        : "Not open public land. It is leased out, and any hunting rights belong to the leaseholder.",
    });
  }
  if (local) {
    out.push({ tone: "local", title: local.name, body: "Local public property. Don't assume hunting is allowed." });
  }

  if ((agency || wma) && privateOwner && !inholding) {
    out.unshift({
      tone: "warning",
      title: "Sources disagree about this spot",
      body: "It falls inside mapped public land, but the county tax roll lists a different owner. Treat it as private until you confirm.",
    });
  } else if (parcels.some((p) => p.cls === "tribal")) {
    out.unshift({ tone: "warning", title: "Tribal land", body: "Not open public land. You need the tribe's permission." });
  } else if (publicOwner && !agency && !wma && !limited && !inholding && !section16 && !local) {
    out.push({
      tone: "warning",
      title: "Government owned, access not confirmed",
      body: "The tax roll lists a government owner, but this isn't on the public land map.",
    });
  } else if (parcels.some((p) => p.cls === "school") && !section16) {
    out.push({ tone: "section16", title: "School-owned land", body: "Not open public land. Contact the school or its district." });
  } else if (parcels.some((p) => p.cls === "local") && out.length === 0) {
    out.push({ tone: "local", title: "City or county property", body: "Owned by a local government. Don't assume hunting is allowed." });
  }

  if (out.length === 0) {
    out.push({ tone: "private", title: "Private land", body: "No public land is mapped here. Get the owner's permission before you enter." });
  }
  return out;
}
