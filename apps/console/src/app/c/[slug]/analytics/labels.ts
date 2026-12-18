import type { LeadSource, LeadStatus } from "@flo-os/contracts";

export const SOURCE_LABEL: Record<LeadSource, string> = {
  google_ads: "Google Ads", google_organic: "Google search (organic)", google_maps: "Google Maps / Business Profile",
  meta_ads: "Facebook / Instagram ads", referral: "Referral", website: "Website form", phone: "Phone call",
  repeat_customer: "Repeat customer", other: "Other",
};
export const STATUS_LABEL: Record<LeadStatus, string> = {
  new: "New", contacted: "Contacted", booked: "Appointment booked", quoted: "Quoted",
  won: "Won (signed)", lost: "Lost", spam: "Spam / not a lead",
};
