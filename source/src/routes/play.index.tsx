import { createFileRoute } from "@tanstack/react-router";
import { PlayHubPage } from "@/components/play-view";
export const Route = createFileRoute("/play/")({ component: PlayHubPage });
