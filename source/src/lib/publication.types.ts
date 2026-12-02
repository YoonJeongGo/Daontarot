import type { CounselorProfile, CatalogManagedBlogLink } from "./catalog.types";

export type PublicationDetail = {
  actorId: string;
  isAdmin: boolean;
  counselorId: string;
  active: boolean;
  revision: number;
  reviewToken: string;
  approvalState: "approved" | "existing" | "missing";
  profile: Omit<CounselorProfile, "blogLinks"> & {
    revision: number;
    blogLinks: CatalogManagedBlogLink[];
  };
  weekly: { day: number; start: string; end: string; duration: number }[];
  exceptions: {
    date: string;
    kind: string;
    start: string | null;
    end: string | null;
    duration: number;
    revision: number;
  }[];
  missing: string[];
  history: {
    id: number;
    actorId: string | null;
    previousActive: boolean;
    nextActive: boolean;
    reason: string;
    revision: number;
    createdAt: string;
  }[];
};
export type PublicationPage = {
  items: { id: string; name: string; active: boolean; approved: boolean }[];
  page: number;
  total: number;
};
