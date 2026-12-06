import { featurePausedResponse } from "@/lib/featurePausedResponse";

export function GET() {
  return featurePausedResponse("Alerts");
}

export function POST() {
  return featurePausedResponse("Alerts");
}
