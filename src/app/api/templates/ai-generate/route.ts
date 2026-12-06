import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json({ error: "Use Add a form to create a form from a document." }, { status: 404 });
}
