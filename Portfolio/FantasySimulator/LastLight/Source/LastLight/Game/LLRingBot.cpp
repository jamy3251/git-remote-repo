#include "Game/LLRingBot.h"
#include "Engine/World.h"
#include "Game/LLFigure.h"
#include "Game/LLPlayer.h"
#include "Game/LLProps.h"
#include "Game/LLRingGame.h"
#include "Misc/CommandLine.h"

using namespace LLRingMap;
using R = FLLRing;
using EPhase = ALLRingGame::EPhase;

ALLRingGame* ALLRingBot::G() const { return GetWorld()->GetAuthGameMode<ALLRingGame>(); }
FString ALLRingBot::Prefix() const { return FString::Printf(TEXT("d%d_p%d_"), G()->Rules.Day, int32(G()->Phase)); }
FString ALLRingBot::Order() const { FString A, B; return Policy.Split(TEXT(":"), &A, &B) ? A : Policy; }
FString ALLRingBot::Hollow() const { FString A, B; return Policy.Split(TEXT(":"), &A, &B) ? B : FString(TEXT("call")); }
void ALLRingBot::Use_(float W) { Press = W; G()->Use(); }

bool ALLRingBot::Route(const FVector& P, float Reach, const FVector& Look)
{
	ALLRingGame* g = G();
	ALLPlayer* Me = g->Player.Get();
	const FVector H = Me->GetActorLocation();
	if (FVector::Dist2D(H, P) < Reach)
	{
		if (!Look.IsZero()) Me->GetController()->SetControlRotation((Look - Me->Eye()).Rotation());
		return true;
	}
	const FVector Door(260, 0, 0);
	const bool bIn = InTavern(H), bWantIn = InTavern(P);
	FVector Next = P;
	if (bIn && !bWantIn) Next = Door + FVector(120, 0, 0);
	else if (!bIn)
	{
		const FVector Pt = bWantIn ? Door : P;
		if (FVector::Dist2D(H, Pt) < 2000) Next = Pt;
		else
		{
			float Dm = 0, Om = 0, Dt = 0;
			const int32 Rm = Nearest(H, &Dm, &Om), Rt = Nearest(Pt, &Dt);
			const bool bCross = Dm < 1500;
			if (FMath::Abs(Om) > 800) Next = LLRingMap::Road(Rm, Dm);
			else if (Rm != Rt && !bCross) Next = LLRingMap::Road(Rm, FMath::Max(0.f, Dm - 500));
			else
			{
				const float Cur = Rm == Rt ? Dm : 0;
				Next = FMath::Abs(Dt - Cur) < 700 ? Pt : LLRingMap::Road(Rt, FMath::Max(0.f, Cur + FMath::Sign(Dt - Cur) * 500));
			}
		}
		// 사슴 우리를 가로지르지 않는다: 가는 길이 우리를 지나면 가까운 모퉁이로 돌아간다
		{
			const FVector C = Pen();
			const float M = PenHalf() + 260;
			auto Inside = [&](const FVector& Q) { return FMath::Abs(Q.X - C.X) < M && FMath::Abs(Q.Y - C.Y) < M; };
			bool bHit = false;
			for (float a = .1f; a <= 1.f && !bHit; a += .1f) bHit = Inside(FMath::Lerp(H, Next, a));
			if (bHit && Inside(H) && !InPen(H))
			{
				// 울타리 곁에 붙어 있으면 먼저 바깥으로 한 걸음 나온다
				const FVector D = H - C;
				Next = FMath::Abs(D.X) > FMath::Abs(D.Y) ? FVector(C.X + FMath::Sign(D.X) * (M + 200), H.Y, 0) : FVector(H.X, C.Y + FMath::Sign(D.Y) * (M + 200), 0);
			}
			else if (bHit && !Inside(H))
			{
				FVector Best = Next; float Bd = 1e9f;
				for (int32 sx = -1; sx <= 1; sx += 2) for (int32 sy = -1; sy <= 1; sy += 2)
				{
					const FVector K(C.X + sx * (M + 150), C.Y + sy * (M + 150), 0);
					bool bClear = true;
					for (float a = .1f; a <= 1.f; a += .1f) bClear &= !Inside(FMath::Lerp(H, K, a));
					const float Dk = FVector::Dist2D(H, K) + FVector::Dist2D(K, Next);
					if (bClear && FVector::Dist2D(H, K) > 120 && Dk < Bd) { Bd = Dk; Best = K; }
				}
				Next = Best;
			}
		}
		if (bWantIn && FVector::Dist2D(H, Door) < 160) Next = FVector(-200, 0, 0);   // 문틀에 걸리지 않게 문 한가운데로 들어간다
		if (bWantIn && H.X < 200 && FMath::Abs(H.Y) < 120) Next = FVector(-200, 0, 0);
	}
	Go(Next, FVector::ZeroVector, 1);
	return false;
}

bool ALLRingBot::Talk(const FString& Who, const FVector& Stand)
{
	ALLRingGame* g = G();
	const FString Key = FString::Printf(TEXT("%d_%d_%s"), g->Rules.Day, int32(g->Phase), *Who);
	if (Heard.Contains(Key)) return true;
	const TWeakObjectPtr<ALLFigure>* F = g->People.Find(Who);
	if (!F || !F->IsValid()) { Heard.Add(Key); return true; }
	const FVector Head = (*F)->GetActorLocation() + FVector(0, 0, 135);
	if (!Route(Stand, 45, Head)) { Since = 0; return false; }
	if (g->IsTalking() || Press > 0) { Since = 0; return false; }
	const FString P = g->Prompt();
	if (P.StartsWith(TEXT("E ")) && P.Contains(g->Story.NameOf(Who))) { Shot(TEXT("talk_") + Who); Use_(.35f); Since = 0; return false; }
	if (g->Focus() != Who && (Since += GetWorld()->GetDeltaSeconds()) < 2.5f)
	{
		// 얼굴이 안 잡히면 한 걸음 다가선다
		Go((*F)->GetActorLocation(), Head, 150);
		return false;
	}
	if ((Since += GetWorld()->GetDeltaSeconds()) < .5f) return false;
	Heard.Add(Key); Since = 0;
	return true;
}

bool ALLRingBot::TalkAll(const TArray<FString>& Who)
{
	ALLRingGame* g = G();
	const FVector Mid(-620, 0, 0);
	for (const FString& W : Who)
	{
		const TWeakObjectPtr<ALLFigure>* F = g->People.Find(W);
		if (!F || !F->IsValid()) continue;
		const FVector S = (*F)->GetActorLocation() * FVector(1, 1, 0);
		const FVector Stand = InTavern(S) ? S + (Mid - S).GetSafeNormal2D() * 190 : S + (g->Player->GetActorLocation() - S).GetSafeNormal2D() * 190;
		if (!Talk(W, Stand)) return false;
	}
	return true;
}

int32 ALLRingBot::Pick() const
{
	const ALLRingGame* g = G();
	const FString O = Order();
	for (int32 i = 0; i < O.Len(); ++i)
		for (int32 r = 0; r < R::Roads; ++r)
			if (O.Mid(i, 1) == R::Key(r) && g->Rules.Next(r) < R::Slots) return r;
	return -1;
}

// ---------- 매 순간 ----------

void ALLRingBot::Tick(float Dt)
{
	AActor::Tick(Dt);
	ALLRingGame* g = G();
	if (bDone || !g || !g->Player.IsValid()) return;
	T += Dt; Press -= Dt; Wait -= Dt;
	Measure(int32(g->Phase));
	ALLPlayer* Me = g->Player.Get();
	const FVector Here = Me->GetActorLocation();
	if (LastPhase != int32(g->Phase)) { LastPhase = int32(g->Phase); PlayFor = 0; bDuskSet = false; bOrdered = false; bAsked = false; bHanded = false; Signal = 0; Verdicts[0] = Verdicts[1] = 0; AskedFact[0].Reset(); AskedFact[1].Reset(); }
	const bool bWaiting = g->IsTalking() || g->Stage == ELLStage::Card || g->Stage == ELLStage::Dark || g->Stage == ELLStage::Home || g->Stage == ELLStage::End || Me->bFrozen || Wait > 0 || bHome;
	Still = bWaiting || FVector::Dist2D(Here, Last) > 1.f ? 0 : Still + Dt;
	Last = Here;
	bHome = false;
	if (Still > 30) { Finish(false, FString::Printf(TEXT("stuck day=%d phase=%d stage=%d prompt=%s at %s"), g->Rules.Day, int32(g->Phase), int32(g->Stage), *g->Prompt(), *Here.ToCompactString())); return; }
	if (T > 12000) { Finish(false, TEXT("timeout")); return; }

	if (g->Stage == ELLStage::End)
	{
		Shot(TEXT("end"));
		if ((EndFor += Dt) < 1.5f) return;
		if (g->bWantAsk) { g->Number(0); EndFor = 0; return; }
		const FLLRing& X = g->Rules;
		FString Joined;
		int32 NJoined = 0;
		for (int32 r = 0; r < R::Roads; ++r) { Joined += FString::Printf(TEXT("%s%d "), R::Key(r), g->JoinedOn[r]); NJoined += X.Road[r].bJoined; }
		const FString H = Hollow();
		const ELLFate Want = H == TEXT("burn") ? ELLFate::Burned : H == TEXT("call") ? ELLFate::Called : ELLFate::Left;
		UE_LOG(LogTemp, Display, TEXT("G0BOT ring order=%s joined=%s oil=%d yeoul=%s galmae=%s soeun=%s spider=%s loaded=%d"), *X.OrderText(), *Joined, X.Oil,
			FLLLamps::Name(X.Hollows[0].Fate), FLLLamps::Name(X.Hollows[1].Fate), *X.Soeun, FLLRaid::Name(X.Spider), g->bLoaded);
		Finish(X.Day == 7 && NJoined >= 1 && X.Order.Num() > 0 && X.Hollows[0].Fate == Want && X.bRaided, X.OrderText() + TEXT(" ") + Joined);
		return;
	}
	if (g->Stage == ELLStage::Card) return;
	if (g->Stage == ELLStage::Home) { Shot(TEXT("home")); return; }
	if (g->Stage == ELLStage::Dark) { if (!g->Prompt().IsEmpty() && !g->IsTalking() && Press < 0) { Shot(TEXT("dark")); Use_(1); } return; }
	if (Me->bFrozen) return;

	switch (g->Phase)
	{
	case EPhase::Morning: case EPhase::Dinner: Morning(Dt); return;
	case EPhase::Dusk: Dusk(); return;
	case EPhase::Day: Day(Dt); return;
	case EPhase::Night: Night(Dt); return;
	case EPhase::Raid: Raid(Dt); return;
	case EPhase::Market: Market(Dt); return;
	default: return;
	}
}

void ALLRingBot::Morning(float Dt)
{
	ALLRingGame* g = G();
	if (g->Fade < .02f) Shot(TEXT("tavern"));
	if (g->Choices().Contains(TEXT("덕산"))) { if (Press < 0 && !g->IsTalking()) { Shot(TEXT("ask")); Press = 1; g->Number(0); } return; }
	if (g->IsTalking()) return;
	if (!TalkAll(g->Guests())) return;
	int32 QuitAt = 0;
	if (FParse::Value(FCommandLine::Get(), TEXT("G4QuitAt="), QuitAt) && g->Phase == EPhase::Morning && g->Rules.Day == QuitAt) { Finish(true, FString::Printf(TEXT("saved day%d"), QuitAt)); return; }
	if (Route(FVector(-170, 110, 0), 45, LLWorld::HookSpot()) && Press < 0 && g->Prompt().StartsWith(TEXT("E "))) Use_(1);
}

void ALLRingBot::Dusk()
{
	ALLRingGame* g = G();
	if (g->IsTalking() || Press > 0) return;
	FLLRing& X = g->Rules;
	Shot(TEXT("dusk"));
	if (!bDuskSet)
	{
		bDuskSet = true;
		for (int32 r = 0; r < R::Roads; ++r) if (X.Road[r].bTonight) g->Number(r);
		// 이어질 길 -> 이미 이어진 길 -> 기둥이 많은 길
		TArray<int32> Want;
		for (int32 r = 0; r < R::Roads; ++r) if (X.IsComplete(r) && X.Road[r].bMet && !X.Road[r].bJoined) Want.Add(r);
		for (int32 r = 0; r < R::Roads; ++r) if (X.Road[r].bJoined && !Want.Contains(r)) Want.Add(r);
		TArray<int32> Rest;
		for (int32 r = 0; r < R::Roads; ++r) if (!Want.Contains(r) && X.Cost(r) > 0) Rest.Add(r);
		Rest.Sort([&X](int32 A, int32 B) { return X.Built(A) > X.Built(B); });
		Want.Append(Rest);
		for (int32 r : Want) if (X.NightCost() + X.Cost(r) <= X.Oil) g->Number(r);
		Press = 1.2f;
		return;
	}
	Shot(TEXT("dusk_set"));
	g->Number(4);
	Press = 1;
}

// ---------- 낮 ----------

void ALLRingBot::Day(float Dt)
{
	ALLRingGame* g = G();
	ALLPlayer* Me = g->Player.Get();
	const FVector Here = Me->GetActorLocation();
	if (g->IsTalking() && !g->IsOutside()) return;
	if (!g->IsOutside())
	{
		// 낮을 마치러 들어왔거나, 이제 막 나간다
		if (bHome || g->DayLeft < 120 || Pick() < 0)
		{
			if (Route(FVector(-170, 110, 0), 45, LLWorld::HookSpot()) && Press < 0 && g->Prompt().StartsWith(TEXT("E 낮을"))) { Shot(TEXT("day_end")); Use_(1); }
			return;
		}
		Route(FVector(500, 0, 0), 60);
		return;
	}
	Shot(TEXT("day"));
	// 돌아갈 시간: 길 위 거리만큼
	float D = 0;
	Nearest(Here, &D);
	const bool bLate = g->DayLeft < D / 430 + 45;
	const int32 Road = Pick();
	if (bLate || Road < 0 || (g->Rules.Stock == 0 && g->Rules.Cart == 0 && !g->Rules.bShoulder))
	{
		if (g->Cart->Puller.IsValid() && Press < 0) { Use_(.3f); return; }
		if (Me->bCovered) g->Cover();
		Route(FVector(-170, 110, 0), 45, LLWorld::HookSpot());
		return;
	}
	if (Press > 0) return;
	const int32 N = g->Rules.Next(Road);
	if (N >= R::Gate(Road) && Play(Road)) return;
	if (!Build(Road)) bHome = true;
}

bool ALLRingBot::Play(int32 Road)
{
	ALLRingGame* g = G();
	ALLPlayer* Me = g->Player.Get();
	const FLLRing& X = g->Rules;
	const float Dt = GetWorld()->GetDeltaSeconds();
	PlayFor += Dt;
	if (PlayFor > 600) { Finish(false, FString::Printf(TEXT("play %s took too long"), R::Key(Road))); return true; }
	const bool bNeed = Road == R::N ? !X.Road[R::N].bMet : Road == R::E ? !g->bDeerDone || !X.Road[R::E].bMet : Road == R::S ? !g->bFerryDone || !X.Road[R::S].bMet : !X.Road[R::W].bMet;
	if (!bNeed) { if (Me->bCovered && !InForest(Me->GetActorLocation())) g->Cover(); return false; }
	if (g->Cart->Puller.IsValid()) { if (Press < 0) Use_(.3f); return true; }
	const FVector Here = Me->GetActorLocation();
	switch (Road)
	{
	case R::N:
		if (X.Road[R::N].bMet) return false;
		Shot(TEXT("school"));
		Talk(TEXT("eungyeol"), Home(TEXT("eungyeol")) + FVector(190, 0, 0));
		return true;
	case R::E:
	{
		if (g->bDeerDone)
		{
			if (X.Road[R::E].bMet) return false;
			Shot(TEXT("pen_done"));
			Talk(TEXT("tuga"), Home(TEXT("tuga")) + FVector(190, 0, 0));
			return true;
		}
		// 사슴을 하나씩 우리 문으로 민다: 사슴 뒤, 문 반대쪽에 선다
		AActor* Deer = nullptr;
		for (const auto& A : g->Deer) if (A.IsValid() && !InPen(A->GetActorLocation())) { Deer = A.Get(); break; }
		if (!Deer) return true;
		Shot(TEXT("deer"));
		const FVector P = Deer->GetActorLocation(), C = Pen();
		// 우리 안에 들어와 버렸으면 문으로 나간다
		if (FMath::Abs(Here.X - C.X) < PenHalf() + 30 && FMath::Abs(Here.Y - C.Y) < PenHalf() + 30)
		{
			Go(FMath::Abs(Here.X - C.X) > 180 ? FVector(C.X, Here.Y, 0) : FVector(C.X, C.Y - PenHalf() - 700, 0), FVector::ZeroVector, 1);
			return true;
		}
		// 울타리에 걸려 멈추면 우리에서 물러났다가 다시 돈다
		Backoff -= GetWorld()->GetDeltaSeconds();
		if (Still > 2 && Backoff < -2) Backoff = 1.6f;
		if (Backoff > 0) { const FVector Away = (Here - C).GetSafeNormal2D(); Go(Here + (Away + FVector(-Away.Y, Away.X, 0) * .6f) * 500, FVector::ZeroVector, 1); return true; }
		// 우리 남쪽(길 쪽)이면 남쪽 모퉁이 -> 북쪽 모퉁이 -> 문. 울타리를 가로질러 밀지 않는다
		const float Sx = FMath::Sign(P.X - C.X + .1f), Far = PenHalf() + 700;
		// 문 정면이면 한가운데로, 울타리 곁이면 울타리를 따라 옆으로, 멀면 문 앞 자리로
		FVector To = FMath::Abs(P.X - C.X) < 220 ? C : P.Y > C.Y - PenHalf() - 450 ? FVector(C.X, P.Y, 0) : FVector(C.X, C.Y - PenHalf() - 350, 0);
		if (P.Y > C.Y + PenHalf() + 100 && FMath::Abs(P.X - C.X) < PenHalf() + 400) To = FVector(C.X + Sx * Far, C.Y + Far, 0);
		else if (P.Y > C.Y - PenHalf() - 150) To = FVector(C.X + Sx * Far, C.Y - Far, 0);
		const FVector U = (P - To).GetSafeNormal2D();
		const float Dist = FVector::Dist2D(Here, P);
		if (FVector::Dist2D(Here, LLRingMap::Road(R::E, 86500)) > 6000 && FVector::Dist2D(Here, P) > 3000) { Route(LLRingMap::Road(R::E, 86500), 300); return true; }
		if (Dist > 1050)
		{
			FVector Behind = P + U * 1100;
			// 가는 길에 사슴 곁을 지나면 놀란다. 옆으로 돌아간다
			if (FMath::PointDistToSegment(P, Here, Behind) < 900) { const FVector Side = FVector(-U.Y, U.X, 0) * (FVector::DotProduct(Here - P, FVector(-U.Y, U.X, 0)) > 0 ? 1 : -1); Behind = P + Side * 1300 + U * 600; }
			// 설 자리가 우리 안이면 북쪽 울타리 밖으로 뺀다
			auto Out = [&](FVector Q) { const FVector D = Q - C; if (FMath::Abs(D.X) < PenHalf() + 120 && FMath::Abs(D.Y) < PenHalf() + 120) { if (FMath::Abs(D.X) > FMath::Abs(D.Y)) Q.X = C.X + FMath::Sign(D.X) * (PenHalf() + 160); else Q.Y = C.Y + FMath::Sign(D.Y) * (PenHalf() + 160); } return Q; };
			Behind = Out(Behind);
			Go(Behind, FVector::ZeroVector, 1);
			return true;
		}
		FVector Push = P + U * 600;
		{ const FVector D = Push - C; if (FMath::Abs(D.X) < PenHalf() + 120 && FMath::Abs(D.Y) < PenHalf() + 120) { if (FMath::Abs(D.X) > FMath::Abs(D.Y)) Push.X = C.X + FMath::Sign(D.X) * (PenHalf() + 160); else Push.Y = C.Y + FMath::Sign(D.Y) * (PenHalf() + 160); } }
		Go(Push, P, 1);
		return true;
	}
	case R::S:
	{
		if (g->bFerryDone)
		{
			if (X.Road[R::S].bMet) return false;
			if (!g->People.Contains(TEXT("mulsae"))) return true;
			Shot(TEXT("ferry_done"));
			Talk(TEXT("mulsae"), g->People[TEXT("mulsae")]->GetActorLocation() + (LLRingMap::Road(R::S, 84000) - Dock()).GetSafeNormal2D() * 190);
			return true;
		}
		if (!Route(LLRingMap::Road(R::S, 84900), 120, Dock() + FVector(0, 1500, 300))) return true;
		if (g->IsTalking() || Wait > 0) return true;
		Shot(TEXT("signal"));
		// 두 번 빠르게, 숨 한 번, 한 번
		if (Signal == 0) { g->RaiseLight(); Signal = 1; Wait = .8f; }
		else if (Signal == 1) { g->RaiseLight(); Signal = 2; Wait = 2.7f; }
		else if (Signal == 2) { g->RaiseLight(); Signal = 3; Wait = 7.5f; }
		else Signal = 0;
		return true;
	}
	default:
	{
		if (X.Road[R::W].bMet) { if (Me->bCovered) g->Cover(); return false; }
		if (g->bGuided)
		{
			Shot(TEXT("clearing"));
			const TWeakObjectPtr<ALLFigure>* F = g->People.Find(TEXT("neoul"));
			if (!F || !F->IsValid()) return true;
			const FVector S = (*F)->GetActorLocation();
			if (FVector::Dist2D(Here, S) > 400) { Go(S, FVector::ZeroVector, 1); return true; }
			Talk(TEXT("neoul"), S + (Here - S).GetSafeNormal2D() * 190);
			return true;
		}
		if (g->GuideAt == 0)
		{
			Shot(TEXT("forest_edge"));
			if (g->Guide.IsValid()) Talk(TEXT("sori"), g->Guide->GetActorLocation() + FVector(260, 0, 0));
			return true;
		}
		if (!Me->bCovered && Press < 0) { Shot(TEXT("cover")); g->Cover(); Press = .3f; }
		if (!g->Guide.IsValid()) return true;
		Shot(TEXT("follow"));
		const FVector S = g->Guide->GetActorLocation();
		if (FVector::Dist2D(Here, S) > 500) Go(S, FVector::ZeroVector, 1);
		else { bHome = true; Me->GetController()->SetControlRotation((S + FVector(0, 0, 120) - Me->Eye()).Rotation()); }
		return true;
	}
	}
}

bool ALLRingBot::Build(int32 Road)
{
	ALLRingGame* g = G();
	ALLPlayer* Me = g->Player.Get();
	FLLRing& X = g->Rules;
	ALLCart* C = g->Cart;
	const FVector Here = Me->GetActorLocation();
	const int32 N = X.Next(Road);
	if (N >= R::Slots) return true;
	const FVector Stand = StandSpot(Road, N);
	const bool bPull = C->Puller.IsValid();
	if (Me->bCovered && Press < 0 && !InForest(Here)) { g->Cover(); Press = .3f; }
	if (X.bShoulder || X.Road[Road].State[N] == ELLLamp::Post)
	{
		if (bPull) { Use_(.3f); return true; }
		if (!Route(Stand, 70, g->LampAt(Road, N)->GetActorLocation() + FVector(0, 0, 130))) return true;
		const FString P = g->Prompt();
		if (P.StartsWith(TEXT("E 불을")) || P.StartsWith(TEXT("E 기둥을 세운다"))) { Shot(X.bShoulder ? TEXT("plant") : TEXT("light")); Use_(.35f); }
		else if (P.StartsWith(TEXT("("))) { bHome = true; Shot(TEXT("wait_bell")); }   // 종이 울리기를 기다린다
		else bHome = true;   // 기둥이 다 올라오기를 기다린다
		return true;
	}
	if (X.Cart == 0)
	{
		if (X.Stock == 0) return false;
		if (bPull)
		{
			if (Route(g->Pile() + FVector(0, -150, 0), 160)) Use_(.4f);
			return true;
		}
		if (FVector::Dist2D(C->GetActorLocation(), g->Pile()) < 850)
		{
			if (Route(g->Pile() + FVector(0, -90, 0), 60, g->Pile()) && g->Prompt().StartsWith(TEXT("E 기둥을 싣는다"))) { Shot(TEXT("load")); Use_(.6f); }
			return true;
		}
		const FVector Handle = C->GetActorLocation() + C->GetActorForwardVector() * 190;
		if (Route(Handle, 60, C->GetActorLocation()) && g->Prompt() == TEXT("E 수레를 끈다")) Use_(.4f);
		return true;
	}
	const bool bNear = FVector::Dist2D(C->GetActorLocation(), Stand) < 850;
	if (bPull)
	{
		Shot(TEXT("pull"));
		if (Route(Stand, 280)) Use_(.4f);
		return true;
	}
	if (bNear)
	{
		if (Route(C->GetActorLocation() + (Here - C->GetActorLocation()).GetSafeNormal2D() * 150, 90, C->GetActorLocation()) && g->Prompt() == TEXT("E 기둥을 멘다")) Use_(.35f);
		return true;
	}
	const FVector Handle = C->GetActorLocation() + C->GetActorForwardVector() * 190;
	if (Route(Handle, 60, C->GetActorLocation()) && g->Prompt() == TEXT("E 수레를 끈다")) Use_(.4f);
	return true;
}

// ---------- 밤 ----------

void ALLRingBot::Night(float Dt)
{
	ALLRingGame* g = G();
	ALLPlayer* Me = g->Player.Get();
	FLLRing& X = g->Rules;
	const FVector Here = Me->GetActorLocation();
	const FVector In(-170, 110, 0);
	if (g->Stage != ELLStage::Road) return;
	if (R::FHollow* H = g->Hollow())
	{
		const FString Want = Hollow();
		if (H->Fate != ELLFate::None || bOrdered) { Shot(TEXT("return")); if (!g->IsTalking() || H->Fate == ELLFate::Called) Route(In, 60); return; }
		if (!g->Thing.IsValid()) return;
		const FVector Foe = g->Thing->GetActorLocation(), Eyes = Foe + FVector(0, 0, 120);
		const float D = FVector::Dist2D(Foe, Here);
		if (D > 1500) { Route(Foe, 300); return; }
		Me->GetController()->SetControlRotation((Eyes - Me->Eye()).Rotation());
		Shot(TEXT("thing_") + H->Who);
		if (X.IsWeak(*H))
		{
			if (!Go(Foe, Eyes, 260) || g->IsTalking() || Press > 0) return;
			Shot(TEXT("weak_") + H->Who); Press = .6f;
			if (Want == TEXT("burn")) g->RaiseLight();
			else if (Want == TEXT("call") && X.CallsLeft(*H).Num() + H->Answered.Num() >= R::CallsNeeded) { if (X.HasAnswered(*H)) g->Use(); else g->Number(0); }
			else bOrdered = true;   // 부를 말이 없으면 두고 간다
			return;
		}
		if (g->CanStrip()) { Shot(TEXT("strip")); if (Press < 0) Use_(.3f); return; }
		if (g->IsStiff()) { Go(Foe, Eyes, 200); return; }
		if (D < 620 && Press < 0) { Press = .5f; g->RaiseLight(); }
		else if (D >= 620) Go(Foe, Eyes, 500);
		return;
	}
	if (g->NightKind != R::ENight::Soeun) return;
	if (X.Soeun != TEXT("dark") || bHanded) { Shot(TEXT("soeun_home")); if (!g->IsTalking() || X.Soeun == TEXT("home")) Route(In, 60); return; }
	if (!g->Voices.Num()) { Shot(TEXT("to_school")); Route(LLRingMap::Road(R::N, 70000), 200); return; }
	// 공개되지도 새지도 않은 말을 하나씩 물어서 답을 맞춰 본다
	const TArray<FString> Calls = g->SoeunCalls();
	for (int32 v = 0; v < g->Voices.Num(); ++v)
	{
		if (!g->Voices[v].IsValid() || !X.Voices.IsValidIndex(v) || X.Voices[v].bGone) continue;
		const FVector P = g->Voices[v]->GetActorLocation();
		Me->GetController()->SetControlRotation((P + FVector(0, 0, 120) - Me->Eye()).Rotation());
		if (g->IsTalking())
		{
			Shot(TEXT("voice"));
			if (!AskedFact[v].IsEmpty())
			{
				const FString C = g->Caption();
				if (C.Contains(g->Story.Facts[AskedFact[v]].True)) Verdicts[v] = 1;
				else if (!g->Story.Facts[AskedFact[v]].Fake.IsEmpty() && C.Contains(g->Story.Facts[AskedFact[v]].Fake)) Verdicts[v] = -1;
			}
			return;
		}
		if (Press > 0 || g->AimedVoice() != v) return;
		if (Verdicts[v] == 0)
		{
			if (!AskedFact[v].IsEmpty()) { Verdicts[v] = -1; continue; }   // 대답을 못 읽었으면 믿지 않는다
			for (int32 i = 0; i < Calls.Num(); ++i)
				if (!g->Story.Facts[Calls[i]].bPublic && !X.Leaked.Contains(Calls[i])) { AskedFact[v] = Calls[i]; Press = .6f; g->Number(i); return; }
			Finish(false, TEXT("no usable soeun call"));
			return;
		}
		if (Verdicts[v] < 0) continue;
		if (FVector::Dist2D(P, Here) > 260) { Go(P, P + FVector(0, 0, 120), 240); return; }
		if (g->Prompt().StartsWith(TEXT("E 손을"))) { Shot(TEXT("hand")); bHanded = true; Use_(1); }
		return;
	}
	// 둘 다 가짜로 보이면 아무도 데려가지 않는다
	bHanded = true;
}

// ---------- 넷째 날 아침 ----------

void ALLRingBot::Raid(float Dt)
{
	ALLRingGame* g = G();
	ALLPlayer* Me = g->Player.Get();
	const FLLRaid& Q = g->Raid;
	const FVector Here = Me->GetActorLocation();
	if (Q.bOver || g->Stage != ELLStage::Road) return;
	ALLSpider* S = g->Spider;
	if (!S || Q.Spider != ELLSpider::Loose) { Shot(TEXT("raid_after")); Route(FVector(-170, 110, 0), 60); return; }
	const FVector Foe = S->GetActorLocation();
	const float D = FVector::Dist2D(Foe, Here);
	if (D > 1500) { Route(Foe, 900); return; }
	Me->GetController()->SetControlRotation((Foe + FVector(0, 0, 150) - Me->Eye()).Rotation());
	Shot(TEXT("spider"));
	if (g->CanHook()) { Shot(TEXT("hook")); if (Press < 0) Use_(.3f); return; }
	if (S->IsFrozen()) { Go(Foe, Foe + FVector(0, 0, 150), 380); return; }
	if (S->IsShy()) { if (D < 850) Go(Here + (Here - Foe).GetSafeNormal2D() * 300, Foe, 50); else bHome = true; return; }
	if (D < 950 && Press < 0) { Press = .6f; g->RaiseLight(); }
	else if (D >= 950) Go(Foe, Foe + FVector(0, 0, 150), 900);
	else bHome = true;
}

// ---------- 장날 ----------

void ALLRingBot::Market(float Dt)
{
	ALLRingGame* g = G();
	if (g->IsTalking()) return;
	TArray<FString> Who;
	for (const auto& P : g->People) if (P.Value.IsValid()) Who.Add(P.Key);
	Who.Sort();
	if (Who.Num() > 4) Who.SetNum(4);
	if (!g->IsOutside() && PlayFor < 1) { Route(FVector(500, 0, 0), 60); return; }
	PlayFor += Dt;
	if (!bOrdered) { if (!Route(Cross, 900)) return; bOrdered = true; }
	Shot(TEXT("market"));
	if (!TalkAll(Who)) return;
	Route(LLWorld::StartSpot() + FVector(-200, 0, 0), 60);
}
