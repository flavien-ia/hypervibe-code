import { NextResponse } from "next/server";

export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  const authHeader = req.headers.get("authorization");

  // Closed while CRON_SECRET is missing: the comparison would otherwise accept "Bearer undefined".
  if (!secret || authHeader !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    // YOUR CRON LOGIC HERE ({{TASK_NAME}})
    console.log(`[CRON:{{TASK_NAME}}] Executed at ${new Date().toISOString()}`);

    return NextResponse.json({
      success: true,
      task: "{{TASK_NAME}}",
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[CRON:{{TASK_NAME}}] Error:", error);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export async function GET(req: Request) {
  return POST(req);
}
