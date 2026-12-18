/**
 * Seeds a demo workspace with three sample interactive videos:
 *   1. Training quiz  2. Marketing lead capture  3. Branching scenario
 * Idempotent: the demo workspace (slug `demo`) is recreated on every run.
 *
 * Sign in with demo@clickthrough.dev / demo-password-123
 */
import 'dotenv/config';
import { PrismaClient, type Prisma } from '@prisma/client';
import { hashPassword, publicId } from '../src/lib/crypto';
import { ensurePlans } from '../src/services/workspaces';
import { textToCues, toVtt } from '@clickthrough/shared';
import { storage, videoKeys } from '../src/storage';
import { indexTranscript } from '../src/ai/genie';

const db = new PrismaClient();
// Public HLS test stream (Mux test asset) so the demo plays without uploading.
const SAMPLE_HLS = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';
const DEMO_EMAIL = 'demo@clickthrough.dev';
const DEMO_PASSWORD = 'demo-password-123';

type InteractionSeed = Omit<Prisma.InteractionUncheckedCreateInput, 'workspaceId' | 'videoId'>;

async function main() {
  await ensurePlans();
  await db.workspace.deleteMany({ where: { slug: 'demo' } });

  const user = await db.user.upsert({
    where: { email: DEMO_EMAIL },
    create: {
      email: DEMO_EMAIL,
      name: 'Demo Owner',
      passwordHash: await hashPassword(DEMO_PASSWORD),
      emailVerified: new Date(),
    },
    update: { passwordHash: await hashPassword(DEMO_PASSWORD) },
  });

  const ws = await db.workspace.create({
    data: {
      name: 'Demo Workspace',
      slug: 'demo',
      memberships: { create: { userId: user.id, role: 'owner' } },
      subscription: {
        create: {
          planId: 'pro',
          status: 'trialing',
          trialEndsAt: new Date(Date.now() + 14 * 86_400_000),
        },
      },
    },
  });
  const workspaceId = ws.id;

  const [training, marketing] = await Promise.all([
    db.folder.create({ data: { workspaceId, name: 'Training' } }),
    db.folder.create({ data: { workspaceId, name: 'Marketing' } }),
  ]);
  const tagOnboarding = await db.tag.create({
    data: { workspaceId, name: 'onboarding', color: '#2563eb' },
  });

  async function video(
    title: string,
    folderId: string | null,
    settings: Prisma.InputJsonValue,
    interactions: InteractionSeed[],
  ) {
    const v = await db.video.create({
      data: {
        workspaceId,
        folderId,
        publicId: publicId(),
        title,
        sourceType: 'url',
        sourceUrl: SAMPLE_HLS,
        hlsManifestUrl: SAMPLE_HLS,
        status: 'ready',
        durationSec: 634,
        width: 1280,
        height: 720,
        settings,
        published: true,
        publishedAt: new Date(),
        createdById: user.id,
      },
    });
    for (const [i, it] of interactions.entries()) {
      await db.interaction.create({ data: { ...it, workspaceId, videoId: v.id, order: i } });
    }
    return v;
  }

  // 1 ── Training quiz
  const quiz = await video(
    'Workplace Safety Basics (Quiz)',
    training.id,
    {
      passingScore: 70,
      requireCompletion: true,
      transcriptPanel: true,
      genie: { enabled: true, greeting: 'Questions about workplace safety? Ask me.' },
    },
    [
      {
        type: 'question.multiple_choice',
        title: 'Fire exits',
        startTime: 20,
        endTime: 40,
        pauseVideo: true,
        x: 20,
        y: 15,
        width: 60,
        height: 60,
        config: {
          prompt: 'What should you do first when the fire alarm sounds?',
          multiple: false,
          required: true,
          points: 10,
          options: [
            {
              id: 'a',
              label: 'Finish the task you are working on',
              correct: false,
              feedback: 'Leave immediately — tasks can wait.',
            },
            {
              id: 'b',
              label: 'Walk to the nearest marked exit',
              correct: true,
              feedback: 'Correct!',
            },
            {
              id: 'c',
              label: 'Take the elevator',
              correct: false,
              feedback: 'Never use elevators during a fire.',
            },
          ],
          retryLimit: 1,
          mustAnswerToContinue: true,
        },
      },
      {
        type: 'question.true_false',
        title: 'PPE',
        startTime: 90,
        endTime: 110,
        pauseVideo: true,
        x: 20,
        y: 20,
        width: 60,
        height: 50,
        config: {
          prompt: 'Safety glasses are optional in the workshop.',
          correct: false,
          points: 10,
          required: true,
        },
      },
      {
        type: 'question.rating',
        title: 'Course rating',
        startTime: 600,
        endTime: 630,
        pauseVideo: true,
        x: 25,
        y: 25,
        width: 50,
        height: 40,
        config: { prompt: 'How useful was this training?', scale: 5, required: false },
      },
    ],
  );
  await db.videoTag.create({ data: { videoId: quiz.id, tagId: tagOnboarding.id } });

  // 2 ── Marketing lead capture
  const tour = await video('Product Tour with Lead Capture', marketing.id, {}, [
    {
      type: 'text',
      startTime: 2,
      endTime: 8,
      x: 5,
      y: 5,
      width: 50,
      height: 12,
      config: { text: 'Hi {{viewer.first_name | there}} 👋 — here is a 2-minute tour.' },
      style: { color: '#ffffff', background: 'rgba(0,0,0,0.55)', fontSize: 22 },
    },
    {
      type: 'form',
      title: 'Get the full guide',
      startTime: 45,
      endTime: 60,
      pauseVideo: true,
      x: 25,
      y: 15,
      width: 50,
      height: 70,
      config: {
        heading: 'Want the full product guide?',
        fields: [
          { id: 'name', type: 'name', label: 'Name', required: true },
          { id: 'email', type: 'email', label: 'Work email', required: true },
          { id: 'company', type: 'text', label: 'Company', required: false },
        ],
        consent: { required: true, label: 'I agree to receive product emails.' },
        skippable: true,
        identifiesViewer: true,
      },
    },
    {
      type: 'button',
      title: 'Book a demo',
      startTime: 120,
      endTime: 634,
      x: 70,
      y: 80,
      width: 25,
      height: 10,
      config: {
        label: 'Book a demo',
        action: { type: 'link', url: 'https://example.com/demo', newTab: true },
      },
      style: { background: '#2563eb', color: '#ffffff', radius: 8 },
    },
  ]);

  // 3 ── Branching scenario
  const branching = await video('Customer Conversation (Branching)', training.id, {}, []);
  const intro = await db.scene.create({
    data: {
      workspaceId,
      videoId: branching.id,
      name: 'Intro',
      startTime: 0,
      endTime: 60,
      isStart: true,
      posX: 0,
      posY: 0,
    },
  });
  const calm = await db.scene.create({
    data: {
      workspaceId,
      videoId: branching.id,
      name: 'Calm response',
      startTime: 60,
      endTime: 180,
      posX: -200,
      posY: 200,
    },
  });
  const defensive = await db.scene.create({
    data: {
      workspaceId,
      videoId: branching.id,
      name: 'Defensive response',
      startTime: 180,
      endTime: 300,
      posX: 200,
      posY: 200,
    },
  });
  const outro = await db.scene.create({
    data: {
      workspaceId,
      videoId: branching.id,
      name: 'Wrap-up',
      startTime: 300,
      endTime: 360,
      posX: 0,
      posY: 400,
    },
  });
  const choice = await db.interaction.create({
    data: {
      workspaceId,
      videoId: branching.id,
      sceneId: intro.id,
      type: 'question.multiple_choice',
      title: 'How do you respond?',
      startTime: 50,
      endTime: 60,
      pauseVideo: true,
      x: 15,
      y: 20,
      width: 70,
      height: 60,
      config: {
        prompt: 'The customer is upset about a late delivery. How do you respond?',
        multiple: false,
        options: [
          { id: 'calm', label: 'Acknowledge and apologise' },
          { id: 'defensive', label: 'Explain it was not your fault' },
        ],
      },
    },
  });
  await db.edge.createMany({
    data: [
      {
        workspaceId,
        videoId: branching.id,
        fromInteractionId: choice.id,
        fromOptionId: 'calm',
        toSceneId: calm.id,
        label: 'Calm',
      },
      {
        workspaceId,
        videoId: branching.id,
        fromInteractionId: choice.id,
        fromOptionId: 'defensive',
        toSceneId: defensive.id,
        label: 'Defensive',
      },
      { workspaceId, videoId: branching.id, fromSceneId: calm.id, toSceneId: outro.id },
      { workspaceId, videoId: branching.id, fromSceneId: defensive.id, toSceneId: outro.id },
    ],
  });

  // Transcripts (original demo copy) so captions, the transcript panel and Genie work offline.
  for (const [v, text] of [
    [quiz, TRANSCRIPTS.safety],
    [tour, TRANSCRIPTS.tour],
    [branching, TRANSCRIPTS.conversation],
  ] as const) {
    const rel = 'captions/en-transcript.vtt';
    const vtt = toVtt(textToCues(text, v.durationSec ?? 634));
    await storage().putObject(videoKeys.file(v.id, rel), Buffer.from(vtt), 'text/vtt');
    await db.video.update({
      where: { id: v.id },
      data: { captionTracks: [{ lang: 'en', label: 'English', url: rel, kind: 'captions' }] },
    });
    await indexTranscript(v.id);
  }

  console.log(
    `Seeded workspace "${ws.name}" (${ws.id}). Sign in: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`,
  );
}

const TRANSCRIPTS = {
  safety: `Welcome to workplace safety basics. In the next ten minutes we will cover fire exits, protective equipment and how to report a hazard.
Start by learning where the nearest fire exit is from your desk. Exits are marked with green running-figure signs, and the route is lit even during a power cut.
If the alarm sounds, stop what you are doing, leave your belongings and walk to the assembly point in the north car park. Never use the lifts during an evacuation.
Fire doors must stay closed. Propping them open lets smoke spread through the building in seconds.
Personal protective equipment, or PPE, is issued for a reason. In the warehouse that means safety boots, a high-visibility vest and gloves when handling pallets.
Hard hats are required wherever there is overhead work, which is marked with a yellow sign at the entrance of the area.
Check your PPE before every shift. Replace gloves with holes and report damaged boots to your supervisor, who keeps spares in the stores cupboard.
If you see a hazard, such as a spill, a trailing cable or a blocked exit, make the area safe if you can and report it the same day.
Reports go through the safety app or directly to your supervisor. Near misses count too: they help us fix problems before someone is hurt.
First aiders wear a green badge, and the first aid kits are next to every fire exit.
That is the end of the course. Answer the questions to complete it; you need seventy percent to pass.`,
  tour: `Hi, and thanks for taking the tour. In two minutes you will see how teams turn ordinary videos into interactive ones.
Start by uploading a video or pasting a link. Processing creates adaptive streaming versions, a thumbnail and captions automatically.
In the editor, drag questions, buttons and hotspots onto the timeline. Each element can pause the video, branch to another scene or send the viewer to a link.
Forms capture leads right inside the video. Fields map to viewer attributes, so the next time someone watches, the video can greet them by name.
Analytics show who watched, how far they got and what they answered, and every answer can flow to your CRM through integrations and webhooks.
Pricing is per workspace. The Pro plan adds branching, translations and the Genie assistant, and every plan starts with a fourteen-day free trial.
Ready to see it on your own content? Book a demo with the button on screen and we will set up a workspace for your team.`,
  conversation: `In this scenario you are on the support line, and a customer is upset that their order arrived late for the second time.
Listen first. Let the customer finish, then repeat back what you heard so they know you understood.
You now have a choice: stay calm and acknowledge the problem, or defend the company and explain that delays are the courier's fault.
If you stay calm, the customer relaxes. You apologise, check the order history and offer free express delivery on the replacement.
If you get defensive, the customer escalates and asks for a manager. Blaming a third party rarely helps, even when it is true.
Whichever path you took, the lesson is the same: acknowledge feelings, take ownership of the fix and confirm the next step in writing.
Finish every call by summarising what will happen and when, and by thanking the customer for their patience.`,
};

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
