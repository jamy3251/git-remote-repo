#include "Game/LLBot.h"
#include "Engine/World.h"
#include "Game/LLFigure.h"
#include "Game/LLGameMode.h"
#include "Game/LLPlayer.h"
#include "Kismet/KismetSystemLibrary.h"
#include "Misc/CommandLine.h"
#include "UnrealClient.h"

static ALLGameMode* GameOf(const AActor* A) { return A->GetWorld()->GetAuthGameMode<ALLGameMode>(); }

FString ALLBot::Prefix() const { return FString::Printf(TEXT("n%d_"), GameOf(this)->Run->Night()); }

void ALLBot::Measure(int32 Key)
{
	const double Now = FPlatformTime::Seconds();
	if (Wall > 0) Frames.FindOrAdd(Key).Add((Now - Wall) * 1000);
	Wall = Now;
}

void ALLBot::Shot(const FString& Name)
{
	FString Dir;
	const FString Full = Prefix() + Name;
	if (Shots.Contains(Full) || !FParse::Value(FCommandLine::Get(), TEXT("G0Shots="), Dir)) return;
	Shots.Add(Full);
	FScreenshotRequest::RequestScreenshot(Dir / (FString::Printf(TEXT("%02d_"), Shots.Num()) + Full + TEXT(".png")), true, false);
}

void ALLBot::Finish(bool bOk, const FString& Why)
{
	if (bDone) return;
	bDone = true;
	for (auto& F : Frames)
	{
		F.Value.Sort();
		const int32 N = F.Value.Num();
		UE_LOG(LogTemp, Display, TEXT("G0BOT frame stage=%d n=%d median=%.1fms p95=%.1fms max=%.0fms"), F.Key, N, F.Value[N / 2], F.Value[N * 95 / 100], F.Value.Last());
	}
	UE_LOG(LogTemp, Display, TEXT("G0BOT %s %s t=%.0fs"), bOk ? TEXT("PASS") : TEXT("FAIL"), *Why, T);
	UKismetSystemLibrary::QuitGame(this, nullptr, EQuitPreference::Quit, false);
}

bool ALLBot::Go(const FVector& P, const FVector& Look, float Reach)
{
	ALLPlayer* Me = GameOf(this)->Player.Get();
	const FVector D = (P - Me->GetActorLocation()) * FVector(1, 1, 0);
	const bool bThere = D.Size() < Reach;
	Me->GetController()->SetControlRotation(((bThere ? Look : P + FVector(0, 0, 150)) - Me->Eye()).Rotation());
	if (!bThere) Me->AddMovementInput(D.GetSafeNormal());
	return bThere;
}

void ALLBot::Tick(float Dt)
{
	Super::Tick(Dt);
	ALLGameMode* G = GameOf(this);
	if (bDone || !G || !G->Run || !G->Player.IsValid()) return;
	T += Dt; Press -= Dt;
	Measure(int32(G->Stage));
	FLLRun& R = *G->Run;
	const FVector Here = G->Player->GetActorLocation();
	const bool bWaiting = G->IsTalking() || G->Stage == ELLStage::Card || G->Stage == ELLStage::Dark || G->Stage == ELLStage::Home || G->Stage == ELLStage::End;
	Still = bWaiting || FVector::Dist2D(Here, Last) > 1.f ? 0 : Still + Dt;
	Last = Here;
	if (Still > 25) { Finish(false, FString::Printf(TEXT("stuck night=%d stage=%d at %s"), R.Night(), int32(G->Stage), *Here.ToCompactString())); return; }
	if (T > 2400) { Finish(false, TEXT("timeout")); return; }

	switch (G->Stage)
	{
	case ELLStage::End:
	{
		Shot(TEXT("end"));
		if ((EndFor += Dt) < 1.5f) return;
		FString S;
		int32 Bad = 0;
		for (const ELLResult X : R.Results) { S += FString(FLLRun::Name(X)) + TEXT(" "); Bad += X == ELLResult::Fooled || X == ELLResult::Hurt; }
		UE_LOG(LogTemp, Display, TEXT("G0BOT results %s policy=%s seed=%d"), *S, *Policy, R.Seed);
		Finish(R.Results.Num() == 3 && (Policy != TEXT("careful") || Bad == 0), S);
		return;
	}
	case ELLStage::Card: if (T > 1.2f) Shot(TEXT("card")); return;
	case ELLStage::Home: Shot(TEXT("home")); return;
	case ELLStage::Dark:
		if (!G->Prompt().IsEmpty() && !G->IsTalking() && Press < 0) { Shot(TEXT("dark")); Press = 1; G->Use(); }
		return;
	case ELLStage::Evening: Evening(Dt); return;
	default: Road(Dt);
	}
}

void ALLBot::Evening(float Dt)
{
	ALLGameMode* G = GameOf(this);
	ALLPlayer* Me = G->Player.Get();
	FLLRun& R = *G->Run;
	if (LastNight != R.Night())
	{
		LastNight = R.Night();
		for (int32 i = 0; i < 2; ++i) { Verdict[i] = 0; Asked[i].Reset(); }
		bDecided = false; Doubts = 0;
	}
	if (G->Fade < .02f) Shot(TEXT("tavern"));
	for (const FString& W : {FString(TEXT("baru")), FString(TEXT("soeun")), FString(TEXT("nuri")), FString(TEXT("haeon")), FString(TEXT("boran"))})
	{
		if (!G->People.Contains(W)) continue;
		if (G->Served.Contains(W) && G->LineAt.FindRef(W) >= R.LinesFor(W).Num()) continue;
		if (!G->Served.Contains(W) && !Me->bBowl)
		{
			if (G->IsTalking()) return;
			if (Go(LLWorld::TraySpot() + FVector(0, 130, 0), LLWorld::TraySpot(), 45) && Press < 0) { Press = .5f; G->Use(); }
			return;
		}
		const FVector S = LLWorld::SeatOf(W);
		const FVector Stand = W == TEXT("boran") ? FVector(-250, -110, 0) : FVector(S.X, S.Y > 0 ? 195 : -195, 0);
		if (Go(Stand, S + FVector(0, 0, 135), 50) && !G->IsTalking() && Press < 0) { Press = .4f; G->Use(); Shot(TEXT("talk_") + W); }
		return;
	}
	if (!G->IsTalking() && Go(FVector(-170, 110, 0), LLWorld::HookSpot(), 45) && Press < 0) { Press = 1; G->Use(); }
}

void ALLBot::Road(float Dt)
{
	ALLGameMode* G = GameOf(this);
	ALLPlayer* Me = G->Player.Get();
	FLLRun& R = *G->Run;
	const FVector Here = Me->GetActorLocation();
	const bool bCareful = Policy == TEXT("careful");
	auto Along = [&](float Ahead) { const float X = Here.X + Ahead; return X < 200 ? FVector(X, 0, 0) : LLWorld::Road(X); };
	auto Face = [&](int32 V) { Me->GetController()->SetControlRotation((G->Figures[V]->GetActorLocation() + FVector(0, 0, 120) - Me->Eye()).Rotation()); };

	if (G->Stage == ELLStage::Escort || bDecided)
	{
		if (Me->bFrozen || (G->IsTalking() && G->Stage == ELLStage::Road)) return;
		if (G->Stage == ELLStage::Escort && Here.X < 5000) Shot(TEXT("escort"));
		if (Here.X < 1800) Shot(TEXT("back"));
		Go(Along(-300), FVector::ZeroVector, 1);
		return;
	}
	if (!G->bEncounter)
	{
		if (Here.X > 900) Shot(TEXT("road"));
		if (Here.X > 18500) { bDecided = true; return; }
		Go(Along(300), FVector::ZeroVector, 1);
		return;
	}
	if (G->IsTalking())
	{
		const int32 A = G->Aimed();
		if (A >= 0) { Face(A); Shot(TEXT("voice")); }
		return;
	}
	if (Press > 0) return;
	if (G->bDoubt)
	{
		// 일부러 한 번 틀려 본다: 사람은 물러서고 빈것은 고개를 끄덕인다
		Shot(TEXT("doubt")); Press = 1;
		const FString W[] = {TEXT("boran"), TEXT("baru"), TEXT("nuri"), TEXT("haeon")};
		for (int32 i = 0; i < 4; ++i) if ((W[i] == R.FirstServed) == (Doubts > 0)) { ++Doubts; G->Number(i); return; }
	}

	// 누구를 볼까: 아직 모르는 쪽 -> 사람 같은 쪽
	int32 Target = -1;
	for (int32 i = 0; i < G->Figures.Num(); ++i)
	{
		if (R.Voices[i].bGone || !G->Figures[i].IsValid()) continue;
		if (Target < 0) Target = i;
		else if (bCareful && Verdict[Target] != 0 && (Verdict[i] == 0 || Verdict[i] > Verdict[Target])) Target = i;
	}
	if (Target < 0) { bDecided = true; return; }
	Face(Target);
	if (G->Aimed() != Target) return;

	if (bCareful && Verdict[Target] == 0)
	{
		const TArray<FString> C = R.Calls();
		if (Asked[Target].IsEmpty())
		{
			// 봇도 진짜인지는 모른다. 공개되지도 새지도 않은 것을 묻고, 식탁에서 들은 답과 맞춰 본다.
			for (int32 i = 0; i < C.Num(); ++i)
				if (!G->Story.Facts[C[i]].bPublic && !R.IsLeaked(C[i])) { Asked[Target] = C[i]; Press = .5f; G->Number(i); return; }
			Finish(false, TEXT("no usable call"));
			return;
		}
		const FLLReply* A = R.Voices[Target].Said.Find(Asked[Target]);
		if (!A) { Asked[Target].Reset(); return; }
		Verdict[Target] = A->Text == G->Story.Facts[Asked[Target]].True ? 1 : -1;
		return;
	}
	if (Policy == TEXT("cruel") || Verdict[Target] < 0) { Press = 3; Shot(TEXT("flare")); G->RaiseLight(); return; }
	if (G->CanHand()) { Shot(TEXT("hand")); Press = 1; bDecided = true; G->Use(); return; }
	Go(G->Figures[Target]->GetActorLocation(), FVector::ZeroVector, 150);
}
