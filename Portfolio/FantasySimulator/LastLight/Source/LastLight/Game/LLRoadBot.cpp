#include "Game/LLRoadBot.h"
#include "Engine/World.h"
#include "Game/LLFigure.h"
#include "Game/LLPlayer.h"
#include "Game/LLProps.h"
#include "Game/LLRoadGame.h"
#include "Misc/CommandLine.h"

using EStep = ALLRoadGame::EStep;
static ALLRoadGame* RoadOf(const AActor* A) { return A->GetWorld()->GetAuthGameMode<ALLRoadGame>(); }

FString ALLRoadBot::Prefix() const { return FString::Printf(TEXT("s%d_"), int32(RoadOf(this)->Step)); }
void ALLRoadBot::Press_(float Wait) { Press = Wait; RoadOf(this)->Use(); }
FString ALLRoadBot::Fate() const { FString A, B; return Policy.Split(TEXT(":"), &A, &B) ? A : Policy; }
FString ALLRoadBot::Hunt() const { FString A, B; return Policy.Split(TEXT(":"), &A, &B) ? B : FString(TEXT("chase")); }

bool ALLRoadBot::Follow(float ToX)
{
	const float X = RoadOf(this)->Player->GetActorLocation().X;
	if (FMath::Abs(X - ToX) < 60) return true;
	const float N = X + FMath::Clamp(ToX - X, -300.f, 300.f);
	Go(N < 200 ? FVector(N, 0, 0) : LLWorld::Road(N), FVector::ZeroVector, 1);
	return false;
}

void ALLRoadBot::Tick(float Dt)
{
	AActor::Tick(Dt);
	ALLRoadGame* G = RoadOf(this);
	if (bDone || !G || !G->Player.IsValid()) return;
	T += Dt; Press -= Dt;
	Measure(int32(G->Step));
	ALLPlayer* Me = G->Player.Get();
	FLLLamps& R = G->Rules;
	const FVector Here = Me->GetActorLocation();
	const bool bWaiting = G->IsTalking() || G->Stage == ELLStage::Card || G->Stage == ELLStage::Dark || G->Stage == ELLStage::Home || G->Stage == ELLStage::End || LookAround > 0 || bHold || Me->bFrozen;
	Still = bWaiting || FVector::Dist2D(Here, Last) > 1.f ? 0 : Still + Dt;
	Last = Here;
	if (Still > 25) { Finish(false, FString::Printf(TEXT("stuck step=%d stage=%d lit=%d prompt=%s at %s look=%.1f %s"), int32(G->Step), int32(G->Stage), R.Count(ELLLamp::Lit), *G->Prompt(), *Here.ToCompactString(), LookAround, *G->Raid.Summary())); return; }
	if (T > 3000) { Finish(false, TEXT("timeout")); return; }

	if (G->Stage == ELLStage::End)
	{
		Shot(TEXT("end"));
		if ((EndFor += Dt) < 1.5f) return;
		if (G->bWantAsk) { G->Number(0); EndFor = 0; return; }
		const FString F = Fate(), H = Hunt();
		const ELLFate Want = F == TEXT("burn") ? ELLFate::Burned : F == TEXT("call") ? ELLFate::Called : F == TEXT("leave") ? ELLFate::Left : ELLFate::Fell;
		const FLLRaid& Q = G->Raid;
		const ELLSpider WantSpider = H == TEXT("chase") || H == TEXT("split") ? ELLSpider::Bound : ELLSpider::Fled;
		const bool bYeonho = Q.IsSafe(TEXT("yeonho")), bPau = Q.IsSafe(TEXT("pau"));
		const bool bPorters = H == TEXT("chase") ? !bYeonho && !bPau && Q.BoranHits >= 1 : H == TEXT("split") ? !bYeonho && bPau && Q.Knocks >= 1 : H == TEXT("bell") ? bYeonho && !bPau : bYeonho && bPau;
		UE_LOG(LogTemp, Display, TEXT("G0BOT road fate=%s lit=%d oil=%d lookback=%d told=%s loaded=%d %s"), FLLLamps::Name(R.Fate), R.Count(ELLLamp::Lit), R.Oil, G->bLookedBack, *R.Told, G->bLoaded, *Q.Summary());
		Finish(R.Fate == Want && R.Trips == 2 && Q.Spider == WantSpider && bPorters, FString(FLLLamps::Name(R.Fate)) + TEXT(" ") + Q.Summary());
		return;
	}
	if (G->Stage == ELLStage::Card) return;
	if (G->Stage == ELLStage::Home) { Shot(TEXT("home")); return; }
	if (G->Stage == ELLStage::Dark) { if (!G->Prompt().IsEmpty() && !G->IsTalking() && Press < 0) Press_(1); return; }
	if (Me->bFrozen) return;

	// 저녁: 모두의 말을 듣는다
	if (G->Stage == ELLStage::Evening && G->Step != EStep::Build)
	{
		if (G->Fade < .02f) Shot(TEXT("tavern"));
		if (G->bAsk) { if (Press < 0 && !G->IsTalking()) { Shot(TEXT("ask")); Press = 1; G->Number(1); } return; }
		if (G->IsTalking()) return;
		for (const FString& W : G->Guests())
		{
			if (Asked[0].Contains(FString::FromInt(int32(G->Step)) + W)) continue;
			const FVector S = LLWorld::SeatOf(W);
			const FVector At = W == TEXT("boran") ? FVector(-250, -110, 0) : W == TEXT("yeoul") ? FVector(-820, 130, 0) : W == TEXT("yeonho") ? FVector(-820, -150, 0) : FVector(S.X, S.Y > 0 ? 195 : -195, 0);
			if (!Go(At, S + FVector(0, 0, 135), 50) || Press > 0) return;
			Shot(TEXT("talk_") + W);
			if (G->Prompt().StartsWith(TEXT("E "))) Press_(.4f); else Asked[0] += FString::FromInt(int32(G->Step)) + W + TEXT(",");
			return;
		}
		int32 QuitAt = 0;
		if (FParse::Value(FCommandLine::Get(), TEXT("G3QuitAt="), QuitAt) && ((G->Step == EStep::Morning && QuitAt == 3) || (G->Step == EStep::Dusk && QuitAt == 2))) { Finish(true, FString::Printf(TEXT("saved day%d"), QuitAt)); return; }
		if (Go(FVector(-170, 110, 0), LLWorld::HookSpot(), 45) && Press < 0) Press_(1);
		return;
	}
	if (G->Step == EStep::Raid) { RaidTick(Dt); return; }

	if (G->Step == EStep::Build)
	{
		const int32 N = R.Next(), Lit = R.Count(ELLLamp::Lit);
		ALLCart* C = G->Cart;
		const bool bPull = C->Puller.IsValid();
		if (Lit == 3) Shot(TEXT("three"));
		if (Press > 0) return;
		if (R.IsDone())
		{
			// 돌아본다. 화면에 안내가 없다는 것도 함께 확인한다.
			if (!bTurn) { bTurn = true; LookAround = 40; Shot(TEXT("last")); }
			LookAround -= Dt;
			if (LookAround > 0) { Me->GetController()->SetControlRotation((LLWorld::Road(Here.X - 4000) + FVector(0, 0, 150) - Me->Eye()).Rotation()); if (LookAround < 36) Shot(TEXT("lookback")); return; }
			if (Here.X < 40000) Shot(TEXT("walkhome"));
			Follow(-200);
			return;
		}
		if (R.bShoulder || R.State[N] == ELLLamp::Post)
		{
			if (R.bShoulder && FVector::Dist2D(Here, G->Stand(N)) < 250) Shot(TEXT("shoulder"));
			if (Go(G->Stand(N), G->Lamps[N]->GetActorLocation() + FVector(0, 0, 130), 70) && G->Prompt().StartsWith(TEXT("E "))) { Shot(R.bShoulder ? TEXT("carry") : TEXT("post")); Press_(.4f); }
			return;
		}
		if (R.Cart == 0)
		{
			if (!bPull) { if (FVector::Dist2D(C->GetActorLocation(), FVector(330, 420, 0)) < 800) { if (Go(FVector(330, 330, 0), FVector(330, 420, 0), 60)) Press_(1); return; } }
			else { if (Follow(330)) Press_(.5f); return; }
		}
		if (!bPull)
		{
			const bool bHere = R.Cart > 0 && FVector::Dist2D(C->GetActorLocation(), G->Stand(N)) < 850;
			const FVector Handle = C->GetActorLocation() + C->GetActorForwardVector() * 190;
			if (Go(Handle, C->GetActorLocation(), 60)) { Press_(.4f); (void)bHere; }
			return;
		}
		Shot(TEXT("pull"));
		if (Lit == 9) Shot(TEXT("friend"));
		if (Follow(FLLLamps::Spot(N) + 200)) Press_(.4f);
		return;
	}

	// 밤
	if (G->Step == EStep::Homeward || R.Fate != ELLFate::None || bDecided)
	{
		if (G->IsTalking() && G->Step == EStep::Homeward && R.Fate == ELLFate::Burned) { Shot(TEXT("fire")); return; }
		if (Here.X < 29000) Shot(TEXT("return"));
		Follow(-200);
		return;
	}
	if (!G->Thing.IsValid()) return;
	const FVector Foe = G->Thing->GetActorLocation();
	const float D = FVector::Dist2D(Foe, Here);
	const FVector Eyes = Foe + FVector(0, 0, 120);
	if (G->Step == EStep::Hunt)
	{
		if (D > 1500) { Follow(Here.X + 300); return; }
		Me->GetController()->SetControlRotation((Eyes - Me->Eye()).Rotation());
		Shot(TEXT("thing"));
		if (Fate() == TEXT("fall")) return;
		if (G->CanStrip()) { Shot(TEXT("strip")); if (Press < 0) Press_(.3f); return; }
		if (G->IsStiff()) { Go(Foe, FVector::ZeroVector, 200); return; }
		if (D < 620 && Press < 0) { Press = .5f; G->RaiseLight(); }
		return;
	}
	if (G->Step == EStep::Weak)
	{
		if (!Go(Foe, Foe, 260) || G->IsTalking() || Press > 0) return;
		Shot(TEXT("weak")); Press = .6f;
		if (Fate() == TEXT("burn")) G->RaiseLight();
		else if (Fate() == TEXT("call")) { if (R.HasAnswered()) G->Use(); else G->Number(0); }
		else bDecided = true;
	}
}

void ALLRoadBot::RaidTick(float Dt)
{
	ALLRoadGame* G = RoadOf(this);
	ALLPlayer* Me = G->Player.Get();
	const FLLRaid& Q = G->Raid;
	const FVector Here = Me->GetActorLocation();
	const FString H = Hunt();
	bHold = false;
	if (Q.bOver || G->Stage != ELLStage::Road) return;
	if (Here.X < 30000 && Here.X > 2000) Shot(TEXT("raid_walk"));

	// 방울이 울리면 정책대로 보란을 보내거나 내가 간다
	if (Q.BellsOn() && !bOrdered)
	{
		bOrdered = true;
		Shot(TEXT("bells"));
		if (H == TEXT("split") || H == TEXT("both")) G->Number(1);
	}
	const bool bMine = H == TEXT("bell") || H == TEXT("both");
	if (bMine && G->Porters.IsValidIndex(0) && G->Porters[0].IsValid())
	{
		ALLFigure* P = G->Porters[0].Get();
		const ELLPorter St = Q.Porters[0].State;
		if (St == ELLPorter::Out && Q.BellsOn())
		{
			if (!Go(G->BellAt[0], P->GetActorLocation() + FVector(0, 0, 40), 230)) return;
			Shot(TEXT("porter"));
			if (G->PorterHere() == 0 && Press < 0 && !G->IsTalking()) Press_(1);
			return;
		}
		if (St == ELLPorter::WithMe)
		{
			Shot(TEXT("escort"));
			// 다리를 저는 사람보다 앞서지 않는다
			if (FVector::Dist2D(P->GetActorLocation(), Here) > 450) { bHold = true; Me->GetController()->SetControlRotation((P->GetActorLocation() + FVector(0, 0, 120) - Me->Eye()).Rotation()); return; }
			Go(G->SafeSpot(P->GetActorLocation()) + FVector(0, -150, 0), FVector::ZeroVector, 100);
			return;
		}
	}

	ALLSpider* S = G->Spider;
	if (!S || Q.Spider != ELLSpider::Loose)
	{
		if (Q.Spider == ELLSpider::Bound && S && FVector::Dist2D(S->GetActorLocation(), Here) < 1200 && !bBoundSeen)
		{
			Me->GetController()->SetControlRotation((S->GetActorLocation() + FVector(0, 0, 80) - Me->Eye()).Rotation());
			bHold = true;
			if ((BoundLook += Dt) < 1.2f) return;
			Shot(TEXT("bound")); bBoundSeen = true;
		}
		Follow(-200);
		return;
	}
	const FVector Foe = S->GetActorLocation();
	const float D = FVector::Dist2D(Foe, Here);
	if (D > 1500) { if (FMath::Abs(Here.X - Foe.X) > 1200) Follow(Foe.X - 900); else Go(Foe, Foe, 900); return; }
	Me->GetController()->SetControlRotation((Foe + FVector(0, 0, 150) - Me->Eye()).Rotation());
	Shot(TEXT("spider"));
	if (Me->bFrozen) { Shot(TEXT("knocked")); return; }
	if (G->CanHook()) { Shot(TEXT("hook")); if (Press < 0) Press_(.3f); return; }
	if (S->IsFrozen()) { Go(Foe, Foe + FVector(0, 0, 150), 380); return; }
	// 방울이 울리면 보란을 어디로 보낼지 먼저 정한다
	if (Q.bBells && !bOrdered && (H == TEXT("split") || H == TEXT("both"))) { bHold = true; return; }
	if (S->IsShy()) { if (D < 850) Go(Here + (Here - Foe).GetSafeNormal2D() * 300, Foe, 50); else bHold = true; return; }
	// 한 번은 맞아 본다: chase 는 보란이 막는 것을, split 은 보란이 없을 때 넘어지는 것을 확인한다
	const bool bRash = (H == TEXT("chase") && Q.BoranHits == 0 && Q.Stopped >= 1) || (H == TEXT("split") && Q.Boran >= 0 && Q.Knocks == 0);
	if (bRash) { Shot(TEXT("rash")); Go(Foe, Foe + FVector(0, 0, 150), 100); return; }
	if (D < 950 && Press < 0) { Press = .6f; G->RaiseLight(); }
	else if (D >= 950) Go(Foe, Foe + FVector(0, 0, 150), 900);
}
