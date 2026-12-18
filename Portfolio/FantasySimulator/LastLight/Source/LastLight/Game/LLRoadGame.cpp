#include "Game/LLRoadGame.h"
#include "Components/AudioComponent.h"
#include "Components/LightComponent.h"
#include "Components/PointLightComponent.h"
#include "Engine/PointLight.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "Game/LLFigure.h"
#include "Game/LLPlayer.h"
#include "Game/LLProps.h"
#include "Game/LLRoadBot.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "Kismet/GameplayStatics.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Rules/LLSave.h"

namespace
{
	const FVector Pile(330, 420, 0);             // 기둥 더미
	constexpr float FlareOil = 30, StiffFor = 3.2f;
	const TCHAR* Tells[] = {TEXT("truth"), TEXT("lie"), TEXT("silence")};
	const int32 WalkAt[] = {9, 11, 13, 14};      // 누리가 말을 거는 때(켠 등의 수)
}

LLWorld::FLand ALLRoadGame::Land() const { LLWorld::FLand L; L.Length = 90000; L.bSites = true; return L; }
bool ALLRoadGame::Facing(const FVector& P, float Dot) const { return FVector::DotProduct((P - Player->GetActorLocation()).GetSafeNormal2D(), FRotator(0, Player->GetControlRotation().Yaw, 0).Vector()) > Dot; }
bool ALLRoadGame::NearTo(const FVector& P, float Range) const { return FVector::Dist2D(P, Player->GetActorLocation()) < Range; }
FVector ALLRoadGame::Stand(int32 I) const { return LLWorld::RoadSide(FLLLamps::Spot(I), 110); }

void ALLRoadGame::NewRun(int32 InSeed)
{
	Seed = InSeed;
	FString Err;
	if (!Story.LoadRoad(Book, Err)) { UE_LOG(LogTemp, Fatal, TEXT("%s"), *Err); }
	JournalFile = FPaths::ProjectSavedDir() / TEXT("Playlogs") / FString::Printf(TEXT("G1_%s_%d.jsonl"), *FDateTime::Now().ToString(TEXT("%Y%m%d_%H%M%S")), Seed);
	for (int32 i = 0; i < FLLLamps::Slots; ++i) { ALLLamp* L = GetWorld()->SpawnActor<ALLLamp>(); L->Setup(i); Lamps.Add(L); }
	Bend();
	Cart = GetWorld()->SpawnActor<ALLCart>(FVector(430, 200, 0), FRotator::ZeroRotator); Cart->Setup();
	UMaterialInterface* Wood = LLWorld::Flat({.14f, .085f, .05f});
	for (int32 i = 0; i < FLLLamps::Slots; ++i)
		Placed.Add(LLWorld::Shape(GetWorld(), TEXT("Cylinder"), Pile + FVector(0, (i % 6) * 14 - 35, 8 + i / 6 * 13), {13, 13, 262}, Wood, FRotator(90, 0, 0), false));
	Raid.OnLog = [this](const FString& K, const FString& D) { Rules.Log(K, D); };
	FString Policy;
	if (bLoaded = (UGameplayStatics::HasOption(OptionsString, TEXT("load")) || FParse::Param(FCommandLine::Get(), TEXT("G3Load"))) && Load(); !bLoaded)
	{
		FLLSave::Remove();   // 새로 시작하면 이전 판의 이어 하기는 지운다
		Arrive(TEXT("첫 불빛"), TEXT("첫날. 해가 꺼진 뒤로는 낮도 어둡다."), {TEXT("boran"), TEXT("baru"), TEXT("haeon"), TEXT("nuri")}, [this]
		{
			Step = EStep::Build;
			Player->SetLantern(true);
			Built.Door->SetActorHiddenInGame(true); Built.Door->SetActorEnableCollision(false); Built.Hook->SetActorHiddenInGame(true);
			Tell(TEXT("start"));
		});
	}
	if (FParse::Value(FCommandLine::Get(), TEXT("G1Bot="), Policy))
	{
		Cast<ALLController>(Player->GetController())->bBot = true;
		GetWorld()->SpawnActor<ALLRoadBot>()->Policy = Policy;
	}
}

void ALLRoadGame::SaveJournal()
{
	if (!JournalFile.IsEmpty()) FFileHelper::SaveStringArrayToFile(Rules.Journal, *JournalFile, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
}

void ALLRoadGame::Tell(const FString& Key, TFunction<void()> Then)
{
	const TArray<FLLLine>* L = Book.Find(Key);
	if (!L || !L->Num()) { if (Then) Then(); return; }
	for (int32 i = 0; i < L->Num(); ++i)
	{
		const FLLLine& X = (*L)[i];
		AActor* At = nullptr;
		if (X.Speaker == TEXT("yeoul") && Thing.IsValid()) At = Thing.Get();
		else if (X.Speaker == TEXT("boran") && Guard.IsValid()) At = Guard.Get();
		else if (const TWeakObjectPtr<ALLFigure>* P = People.Find(X.Speaker)) At = P->Get();
		for (int32 k = 0; k < Porters.Num() && !At; ++k) if (Porters[k].IsValid() && Porters[k]->Who == X.Speaker) At = Porters[k].Get();
		Say(X.Speaker, X.Text, At, i == L->Num() - 1 ? Then : nullptr);
	}
}

/** 장이 바뀐다: 사람들이 자리에 앉고 나는 문간에 선다. */
void ALLRoadGame::Arrive(const FString& Title, const FString& Note, const TArray<FString>& Who, TFunction<void()> Then)
{
	Card(Title, Note, 4.f, [this, Then]
	{
		Stage = ELLStage::Evening; FadeTo = 0; Player->bFrozen = false; bOut = false;
		Then();
	});
	Seats = Who; LineAt.Reset(); bAsk = false;
	for (const auto& P : People) if (P.Value.IsValid()) P.Value->Destroy();
	People.Reset();
	if (Thing.IsValid()) Thing->Destroy();
	if (Guard.IsValid()) Guard->Destroy();
	for (const auto& P : Porters) if (P.IsValid()) P->Destroy();
	Porters.Reset();
	if (Spider) { Spider->Destroy(); Spider = nullptr; }
	Friend = nullptr;
	Player->SetLantern(false); Player->SetPost(false); Player->Flame = 1;
	Player->SetActorLocation(LLWorld::StartSpot());
	Player->GetController()->SetControlRotation(FRotator(-4, 180, 0));
	for (const FString& W : Who) People.Add(W, Spawn(W, LLWorld::SeatOf(W), true));
	Built.Door->SetActorHiddenInGame(false); Built.Door->SetActorEnableCollision(true); Built.Hook->SetActorHiddenInGame(false);
	for (const auto& B : Built.Bowls) B->SetActorHiddenInGame(true);
}

/** 등이 없는 곳부터 길이 다르게 휜다. */
void ALLRoadGame::Bend()
{
	LLWorld::Bend.From = FMath::Max(2000.f, Rules.Frontier());
	LLWorld::Bend.Amp = LLWorld::Bend.Amp > 0 ? -950 : 800;
	PlaceLamps();
}

void ALLRoadGame::PlaceLamps()
{
	LLWorld::LayLand(GetWorld(), Built);
	for (int32 i = 0; i < Lamps.Num(); ++i)
	{
		const float D = FLLLamps::Spot(i);
		Lamps[i]->Place(LLWorld::RoadSide(D, 235), (LLWorld::Road(D + 50) - LLWorld::Road(D - 50)).Rotation().Yaw);
	}
}

void ALLRoadGame::ShowLamps(bool bInstant) { for (int32 i = 0; i < Lamps.Num(); ++i) Lamps[i]->Show(Rules.State[i], bInstant); }

FString ALLRoadGame::Day() const
{
	if (Step == EStep::Build || Step == EStep::Walk) return TEXT("day1");
	if (Step == EStep::Morning || Step == EStep::Raid) return Rules.Fate == ELLFate::Fell ? TEXT("day3am_fell") : TEXT("day3am");
	if (Step != EStep::Third) return TEXT("day2");
	return FString(TEXT("day3_")) + FLLLamps::Name(Rules.Fate);
}

// ---------- 글 ----------

FString ALLRoadGame::Prompt() const
{
	if (bQuitAsk) return Super::Prompt();
	if (Stage == ELLStage::End) return bWantAsk ? TEXT("1 넷째 날로 간다     2 여기까지 한다") : TEXT("E 처음 화면으로");
	if (Stage == ELLStage::Dark) return Super::Prompt();
	if (Stage == ELLStage::Card || bAsk) return FString();
	if (Stage == ELLStage::Evening && Player->GetActorLocation().X < 60)
	{
		const FString W = FocusPerson();
		if (!W.IsEmpty())
		{
			if (IsTalking()) return TEXT("E 넘기기");
			return LineAt.FindRef(W) < LinesOf(W).Num() ? TEXT("E ") + Story.NameOf(W) + TEXT(" 이야기를 듣는다") : FString();
		}
		if (Near(LLWorld::HookSpot(), 260) && !IsTalking())
		{
			if (Step == EStep::Dusk) return TEXT("E 등을 들고 나간다 (오늘 저녁은 끝난다)");
			if (Step == EStep::Morning) return TEXT("E 등과 갈고리를 들고 나간다");
			if (Step == EStep::Third) return TEXT("E 하루를 마친다");
		}
		return FString();
	}
	if (Step == EStep::Build)
	{
		const int32 N = Rules.Next();
		const bool bAtSite = N < FLLLamps::Slots && NearTo(Stand(N), 330);
		const bool bAtCart = NearTo(Cart->GetActorLocation(), 260);
		if (Cart->Puller.IsValid()) return TEXT("E 수레를 놓는다");
		if (bAtSite && Rules.State[N] == ELLLamp::Post) return Lamps[N]->IsUp() ? TEXT("E 불을 붙인다") : TEXT("");
		if (Rules.bShoulder) return bAtSite ? TEXT("E 기둥을 세운다") : bAtCart ? TEXT("E 기둥을 도로 싣는다") : TEXT("");
		if (NearTo(Pile, 330) && Rules.Stock > 0 && Rules.Cart < FLLLamps::CartMax && FVector::Dist2D(Cart->GetActorLocation(), Pile) < 900) return TEXT("E 기둥을 싣는다 (여덟 개까지)");
		if (bAtCart) return Rules.Cart > 0 && N < FLLLamps::Slots && FVector::Dist2D(Cart->GetActorLocation(), Stand(N)) < 900 ? TEXT("E 기둥을 멘다") : TEXT("E 수레를 끈다");
	}
	if (Step == EStep::Raid && Stage == ELLStage::Road)
	{
		if (CanHook()) return TEXT("E 갈고리를 바퀴에 건다");
		if (PorterHere() >= 0) return TEXT("E 소리 나는 쪽을 부른다");
		if (Spider && Raid.Spider == ELLSpider::Loose && NearTo(Spider->GetActorLocation(), 1300) && Stun <= 0) return TEXT("F 등을 높이 든다");
		return FString();
	}
	if (Step == EStep::Hunt && Thing.IsValid())
	{
		if (CanStrip()) return TEXT("E 걸친 것을 떼어 낸다");
		if (NearTo(Thing->GetActorLocation(), 1400)) return TEXT("F 등을 높이 든다");
	}
	if (Step == EStep::Weak && Thing.IsValid() && NearTo(Thing->GetActorLocation(), 420) && !IsTalking())
		return Rules.HasAnswered() ? TEXT("E 손을 잡는다") : Rules.CallsLeft().Num() ? TEXT("숫자로 부른다     F 불을 붙인다     (두고 돌아가도 된다)") : TEXT("F 불을 붙인다     (두고 돌아가도 된다)");
	return FString();
}

FString ALLRoadGame::Caption() const
{
	if (IsTalking()) return Super::Caption();
	// 소리를 못 듣는 환경에도 방울의 방향과 박자를 글로 준다
	if (Step == EStep::Raid && RingShow > 0 && Porters.IsValidIndex(LastRing) && Porters[LastRing].IsValid())
		return TEXT("(") + Direction(Porters[LastRing].Get()) + (LastRing == 0 ? TEXT(", 방울이 두 번씩 울린다)") : TEXT(", 방울이 한 번씩 울린다)"));
	return FString();
}

FString ALLRoadGame::Notebook() const
{
	if (!bNotebook || bAsk || (Stage != ELLStage::Evening && Stage != ELLStage::Road)) return FString();
	if (Step == EStep::Raid && Raid.Stopped > 0 && Raid.Spider == ELLSpider::Loose) return FString::Printf(TEXT("멈춘 바퀴   %d / %d"), Raid.Stopped, FLLRaid::Wheels);
	if (Step == EStep::Build && Rules.Trips > 0) return FString::Printf(TEXT("켠 등   %d / %d\n수레에 남은 기둥   %d"), Rules.Count(ELLLamp::Lit), FLLLamps::Slots, Rules.Cart + Rules.bShoulder);
	if (Step != EStep::Dusk && Step != EStep::Hunt && Step != EStep::Weak) return FString();
	const TArray<FString> C = Step == EStep::Weak ? Rules.CallsLeft() : Rules.Known;
	if (!C.Num()) return FString();
	FString Out = Step == EStep::Weak ? TEXT("여울에게 던질 말\n") : TEXT("여울 이야기\n");
	for (int32 i = 0; i < C.Num(); ++i) Out += Step == EStep::Weak ? FString::Printf(TEXT("\n%d   %s"), i + 1, *Story.Facts[C[i]].Topic) : TEXT("\n") + Story.Facts[C[i]].Topic;
	return Out;
}

FString ALLRoadGame::Choices() const
{
	if (Step == EStep::Raid && Stage == ELLStage::Road && Guard.IsValid() && !IsTalking())
	{
		if (Raid.Boran >= 0 && Raid.Porters[Raid.Boran].State == ELLPorter::Out) return TEXT("보란이 방울 쪽으로 가고 있다\n\n3   돌아오라고 한다");
		if (Raid.BellsOn() && Raid.BoranFree())
		{
			FString Out = TEXT("보란을 보낸다\n");
			if (Raid.Porters[0].State == ELLPorter::Out) Out += TEXT("\n1   두 번씩 울리는 방울로");
			if (Raid.Porters[1].State == ELLPorter::Out) Out += TEXT("\n2   한 번씩 울리는 방울로");
			return Out;
		}
	}
	return bAsk && !IsTalking() ? TEXT("덕산이 대답을 기다린다\n\n1   태웠다고 말한다\n2   못 봤다고 한다\n3   아무 말도 하지 않는다") : TEXT("");
}

// ---------- 조작 ----------

void ALLRoadGame::Use()
{
	if (bQuitAsk) return;
	if (Stage == ELLStage::End) { if (!bWantAsk) UGameplayStatics::OpenLevel(this, TEXT("L_Road"), true, TEXT("game=/Script/LastLight.LLGameMode")); return; }
	if (Stage == ELLStage::Dark) { Super::Use(); return; }
	const FString P = Prompt();
	if (P.IsEmpty() || Stage == ELLStage::Card) return;

	if (Stage == ELLStage::Evening && Player->GetActorLocation().X < 60)
	{
		const FString W = FocusPerson();
		if (W.IsEmpty())
		{
			if (Step == EStep::Dusk) StartHunt();
			else if (Step == EStep::Morning) StartRaid();
			else if (Step == EStep::Third) Finish();
			return;
		}
		if (IsTalking())
		{
			if (Queue[0].Age > .4f) { if (Talking.IsValid()) Talking->Stop(); Queue[0].Age = Queue[0].Dur; }
			return;
		}
		const TArray<FLLLine> L = LinesOf(W);
		int32& I = LineAt.FindOrAdd(W);
		if (!L.IsValidIndex(I)) return;
		const FLLLine Line = L[I++];
		for (const FString& F : Line.Facts) Rules.Hear(F);
		Rules.Log(TEXT("hear"), W);
		const bool bQuestion = Step == EStep::Third && Rules.Fate == ELLFate::Burned && W == TEXT("deoksan") && I == L.Num();
		Say(W, Line.Text, People[W].Get(), [this, bQuestion] { if (bQuestion) bAsk = true; });
		return;
	}

	if (Step == EStep::Build)
	{
		const int32 N = Rules.Next();
		if (Cart->Puller.IsValid()) { Cart->Puller = nullptr; return; }
		if (N < FLLLamps::Slots && NearTo(Stand(N), 330))
		{
			if (Rules.State[N] == ELLLamp::Post)
			{
				if (!Lamps[N]->IsUp() || !Rules.Light()) return;
				Lamps[N]->Show(ELLLamp::Lit);
				UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")), .45f, 1.2f);
				SinceLast = 0;
				const int32 Lit = Rules.Count(ELLLamp::Lit);
				if (Friend.IsValid() && WalkSaid < UE_ARRAY_COUNT(WalkAt) && Lit >= WalkAt[WalkSaid])
				{
					const FLLLine& X = Book[TEXT("walk")][WalkSaid++];
					Say(X.Speaker, X.Text, Friend.Get());
				}
				return;
			}
			if (Rules.Plant()) { Player->SetPost(false); Lamps[N]->Show(ELLLamp::Post); return; }
		}
		if (Rules.bShoulder) { if (Rules.PutBack()) { Player->SetPost(false); Cart->ShowPosts(Rules.Cart); } return; }
		if (P.StartsWith(TEXT("E 기둥을 싣는다")) && Rules.Load())
		{
			UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("hammer")), Pile, .6f, .8f);
			Cart->ShowPosts(Rules.Cart);
			for (int32 i = 0; i < Placed.Num() && i < FLLLamps::Slots; ++i) Placed[i]->SetActorHiddenInGame(i >= Rules.Stock);
			if (Rules.Trips == 2)
			{
				Bend();
				if (People.Contains(TEXT("nuri"))) { Friend = People[TEXT("nuri")]; Friend->Follow(Player.Get()); }
				Tell(TEXT("shift"));
			}
			return;
		}
		if (P == TEXT("E 기둥을 멘다")) { if (Rules.Take()) { Player->SetPost(true); Cart->ShowPosts(Rules.Cart); } return; }
		if (P == TEXT("E 수레를 끈다")) Cart->Puller = Player.Get();
		return;
	}
	if (Step == EStep::Raid && Stage == ELLStage::Road)
	{
		if (CanHook() && Raid.Hook())
		{
			Spider->StopWheel(Raid.Stopped - 1);
			Spider->Buck(Player->GetActorLocation());
			UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("hammer")), Spider->GetActorLocation(), .9f, .7f);
			UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("bell1")), Spider->GetActorLocation(), .7f, 1.5f);
			Spider->Speed = 380 * (1 - .07f * Raid.Stopped);
			ChargeWait = FMath::Max(ChargeWait, 3.5f);   // 물러났다가 다시 모인다. 그동안 불빛을 다시 들 틈이 있다
			if (Raid.Spider == ELLSpider::Bound)
			{
				Spider->Bind();
				Hush();
				Say(FString(), TEXT("(거미가 다리를 접고 주저앉는다. 바퀴 여덟 개가 다 멈췄다.)"), nullptr);
				if (Guard.IsValid() && NearTo(Guard->GetActorLocation(), 2500)) Tell(TEXT("raid_bound"));
			}
			else if (Raid.Stopped == FLLRaid::BellsAt) StartBells();
			else Say(FString(), FString::Printf(TEXT("(바퀴 하나가 멈췄다. 거미가 몸을 털며 물러난다.)")), nullptr);
			return;
		}
		const int32 Who = PorterHere();
		if (Who >= 0 && Raid.Reach(Who, false))
		{
			ALLFigure* F = Porters[Who].Get();
			RingLeft[Who] = 1e9f;
			Hush();
			Say(TEXT("나"), TEXT("거기 누구 있어요? 주점에서 왔어요."), nullptr);
			Tell(TEXT("raid_found_") + F->Who, [this, Who]
			{
				if (!Porters.IsValidIndex(Who) || !Porters[Who].IsValid()) return;
				Porters[Who]->Rise(); Porters[Who]->Pace = 230; Porters[Who]->Follow(Player.Get());
			});
		}
		return;
	}
	if (Step == EStep::Hunt && CanStrip() && Rules.Strip())
	{
		const int32 I = Rules.Stripped;
		Thing->DropItem(I - 1);
		UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(I == 3 ? TEXT("bowl") : TEXT("gone")), Thing->GetActorLocation(), .8f);
		Stiff = 0;
		Hush(); Tell(FString::Printf(TEXT("strip%d"), I));
		if (Rules.IsWeak()) { Step = EStep::Weak; bNotebook = true; Thing->Kneel(); return; }
		// 물러났다가 더 빨리 온다
		const FVector Me = Player->GetActorLocation();
		Spread = -1; WalkWait = 1.5f;
		Thing->WalkTo(Me + (Thing->GetActorLocation() - Me).GetSafeNormal2D() * 950, 520);
		return;
	}
	if (Step == EStep::Weak && Rules.HasAnswered() && P == TEXT("E 손을 잡는다") && Rules.Bring())
	{
		const FVector At = Thing->GetActorLocation();   // Spawn 이 땅 높이로 되돌린다
		Thing->Destroy();
		Thing = Spawn(TEXT("yeoul"), At, true);
		Thing->Follow(Player.Get());
		Step = EStep::Homeward;
		Tell(TEXT("bring"));
	}
}

void ALLRoadGame::Number(int32 I)
{
	if (bQuitAsk) return;
	if (Stage == ELLStage::End && bWantAsk)
	{
		if (I > 1) return;
		bWantAsk = false;
		Rules.Log(TEXT("want_next"), I == 0 ? TEXT("yes") : TEXT("no"));
		CardText += I == 0 ? TEXT("\n\n넷째 날은 다음 시제품에서 이어진다.") : TEXT("\n\n여기까지 해 줘서 고맙다.");
		FLLSave::Remove();
		SaveJournal();
		return;
	}
	// 보란에게 하는 말은 누가 말하는 중에도 할 수 있다
	if (Step == EStep::Raid && Stage == ELLStage::Road && Guard.IsValid())
	{
		if (I == 2 && Raid.Recall()) { Guard->Follow(Player.Get()); Say(TEXT("boran"), TEXT("돌아가겠습니다."), Guard.Get()); return; }
		if (I < 2 && Raid.Send(I))
		{
			Guard->WalkTo(BellAt[I] + (Player->GetActorLocation() - BellAt[I]).GetSafeNormal2D() * 120, 330);
			Tell(TEXT("raid_send"));
		}
		return;
	}
	if (IsTalking()) return;
	if (bAsk)
	{
		if (I >= UE_ARRAY_COUNT(Tells)) return;
		bAsk = false; Rules.Told = Tells[I]; Rules.Log(TEXT("tell"), Rules.Told);
		Tell(FString(TEXT("tell_")) + Tells[I], [this, I] { if (I > 0 && People.Contains(TEXT("deoksan"))) { ALLFigure* D = People[TEXT("deoksan")].Get(); D->LookAt = nullptr; D->WalkTo(FVector(-1090, -230, 0), 110); } });
		return;
	}
	if (Step != EStep::Weak || !Thing.IsValid() || !NearTo(Thing->GetActorLocation(), 420)) return;
	const TArray<FString> C = Rules.CallsLeft();
	if (!C.IsValidIndex(I)) return;
	const FString Fact = C[I];
	if (!Rules.Call(Fact)) return;
	Say(TEXT("나"), Story.Facts[Fact].Call, nullptr);
	Say(TEXT("yeoul"), Story.Facts[Fact].True, Thing.Get(), [this]
	{
		if (Rules.HasAnswered()) Tell(TEXT("hand"));
		else if (!Rules.CallsLeft().Num()) Tell(TEXT("nocall"));
	});
}

bool ALLRoadGame::CanStrip() const
{
	if (Step != EStep::Hunt || !Thing.IsValid() || !IsStiff() || !NearTo(Thing->GetActorLocation(), 270)) return false;
	const FVector D = (Thing->GetActorLocation() - Player->GetActorLocation()).GetSafeNormal2D();
	return FVector::DotProduct(D, FRotator(0, Player->GetControlRotation().Yaw, 0).Vector()) > .5f;
}

void ALLRoadGame::RaiseLight()
{
	if (bQuitAsk || Stage != ELLStage::Road || Player->bFrozen || OilLeft <= 0) return;
	if (Step == EStep::Raid)
	{
		if (!Spider || Raid.Spider != ELLSpider::Loose || Stun > 0) return;
		Player->Flare(); OilLeft -= FlareOil;
		UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")), .7f);
		Rules.Log(TEXT("flare"), TEXT("spider"));
		const FVector S = Spider->GetActorLocation();
		if (!NearTo(S, 1150) || !Facing(S, .3f)) return;
		// 보란이 곁에 있으면 다리 하나를 밧줄로 감아 더 오래 붙든다
		const bool bHold = Guard.IsValid() && Raid.Boran < 0 && FVector::Dist2D(Guard->GetActorLocation(), S) < 1300;
		if (!Spider->Freeze(bHold ? 4.6f : 3.2f)) { Say(FString(), TEXT("(거미가 몸을 돌려 불빛을 등진다. 바퀴만 번쩍인다.)"), nullptr); return; }
		if (bHold && !bRope) { bRope = true; Say(FString(), TEXT("(보란이 거미 다리 하나에 밧줄을 감아 당긴다. 거미가 그 자리에 붙는다.)"), nullptr); }
		return;
	}
	if (!Thing.IsValid()) return;
	if (Step == EStep::Weak)
	{
		if (IsTalking() || !NearTo(Thing->GetActorLocation(), 420) || !Rules.Burn()) return;
		UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")));
		APointLight* F = GetWorld()->SpawnActor<APointLight>(Thing->GetActorLocation() + FVector(0, 0, 210), FRotator::ZeroRotator);
		F->PointLightComponent->SetMobility(EComponentMobility::Movable);
		F->PointLightComponent->SetIntensityUnits(ELightUnits::Candelas); F->PointLightComponent->SetIntensity(38);
		F->PointLightComponent->SetAttenuationRadius(2600); F->PointLightComponent->SetCastShadows(false); F->PointLightComponent->SetLightColor(FLinearColor(1, .50f, .18f));
		// 외투 자락을 따라 불꽃이 둘러선다
		const FVector Base(Thing->GetActorLocation().X, Thing->GetActorLocation().Y, 0);
		for (int32 i = 0; i < 11; ++i)
		{
			const float A = i * 2.4f, Tall = 45 + (i * 37) % 75;
			AActor* Tongue = LLWorld::Shape(GetWorld(), TEXT("Cone"), Base + FVector(FMath::Cos(A) * (30 + i * 2), FMath::Sin(A) * (30 + i * 2), Tall / 2), {17, 17, Tall}, LLWorld::Glow({4.2f, 1.3f + i % 3 * .4f, .25f}), FRotator((i * 5) % 11 - 5, 0, (i * 7) % 13 - 6), false);
			Tongue->SetLifeSpan(6 + (i % 4) * .35f);
		}
		Step = EStep::Homeward;
		TWeakObjectPtr<AActor> WF = F;
		Spread = -.01f;
		Tell(TEXT("burn"), [this, WF]
		{
			UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("gone")), .7f);
			if (WF.IsValid()) WF->Destroy();
			if (Thing.IsValid()) { Sky = Thing->GetActorLocation().X; Thing->Destroy(); }
			Spread = 1;      // 여기서부터 양쪽으로 등이 차례로 켜진다
		});
		return;
	}
	if (Step != EStep::Hunt) return;
	Player->Flare(); OilLeft -= FlareOil;
	UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")), .7f);
	Rules.Log(TEXT("flare"));
	const FVector D = Thing->GetActorLocation() - Player->GetActorLocation();
	if (D.Size2D() < 1200 && FVector::DotProduct(D.GetSafeNormal2D(), FRotator(0, Player->GetControlRotation().Yaw, 0).Vector()) > .3f) { Stiff = StiffFor; Thing->Stop(); }
}

// ---------- 장 ----------

void ALLRoadGame::StartDusk()
{
	Checkpoint(2);
	Rules.Dusk();
	ShowLamps(false);
	Step = EStep::Dusk;
	for (AActor* A : Placed) if (A) A->SetActorHiddenInGame(true);
	Arrive(TEXT("이튿날 저녁"), TEXT("등은 열여섯 개. 기름은 세 병."), {TEXT("boran"), TEXT("baru"), TEXT("nuri"), TEXT("haeon"), TEXT("deoksan"), TEXT("yeondu")}, [this] { bNotebook = true; });
}

void ALLRoadGame::StartHunt()
{
	Step = EStep::Hunt; Stage = ELLStage::Road; bOut = false; Stiff = 0; WalkWait = 0;
	OilFull = OilLeft = 420; Oil = 1; WarnStep = 0; DarkFor = 0;
	Player->SetLantern(true);
	Built.Hook->SetActorHiddenInGame(true); Built.Door->SetActorHiddenInGame(true); Built.Door->SetActorEnableCollision(false);
	Thing = Spawn(TEXT("yeoul"), LLWorld::Road(34000), false);
	Thing->SetActorScale3D(FVector(1.2f));
	Thing->Dress();
	Rules.Log(TEXT("out"));
}

void ALLRoadGame::Fall()
{
	bFell = true;
	if (Thing.IsValid()) Thing->Stop();
	Hush();
	OnRescued = [this] { Rules.Leave(true); StartMorning(); };
	Blackout();
}

void ALLRoadGame::GoHome()
{
	Hush();
	if (Rules.Fate == ELLFate::None) Rules.Leave(false);
	if (Rules.Fate != ELLFate::Called) { StartMorning(); return; }
	Stage = ELLStage::Home;
	if (Thing.IsValid()) { Thing->WalkTo(LLWorld::SeatOf(TEXT("yeoul")) + FVector(330, -120, 0), 170); if (People.Contains(TEXT("deoksan"))) Thing->LookAt = People[TEXT("deoksan")].Get(); }
	Tell(TEXT("home_called"), [this] { StartMorning(); });
}

void ALLRoadGame::StartThird()
{
	Rules.NextDay();
	ShowLamps(false);
	Spread = -1;
	Step = EStep::Third;
	TArray<FString> Who = {TEXT("boran"), TEXT("baru"), TEXT("nuri"), TEXT("haeon"), TEXT("deoksan"), TEXT("yeondu")};
	for (const FLLRaid::FPorter& P : Raid.Porters) if (P.State == ELLPorter::Safe) Who.Add(P.Who);
	FString Note;
	switch (Rules.Fate)
	{
	case ELLFate::Burned: Note = TEXT("길이 끝까지 밝다. 주점에 소금 냄새가 난다."); break;
	case ELLFate::Called: Note = TEXT("길은 어둡다. 난로 앞에 이불을 폈다."); Who.Add(TEXT("yeoul")); break;
	case ELLFate::Fell: Note = TEXT("보란이 왼손으로 문을 연다."); break;
	default: Note = TEXT("길은 어둡다. 밤새 방울 소리가 났다."); break;
	}
	Arrive(TEXT("사흘째 저녁"), Note, Who, [this]
	{
		// 문은 열려 있다. 나가서 길을 봐도 된다.
		Built.Door->SetActorHiddenInGame(true); Built.Door->SetActorEnableCollision(false);
	});
	// 돌아온 사람은 사흘은 누워 지낸다
	for (const TCHAR* W : {TEXT("yeoul"), TEXT("yeonho"), TEXT("pau")}) if (People.Contains(W)) People[W]->Kneel();
	SaveJournal();
}

void ALLRoadGame::Finish()
{
	// 문 두드리는 소리. 세 번, 늦게 한 번. 소은은 고개 너머에 살아 있다.
	Stage = ELLStage::Home;
	Rules.Log(TEXT("knock_end"));
	Built.Door->SetActorHiddenInGame(false); Built.Door->SetActorEnableCollision(true);
	Say(FString(), TEXT("(문을 두드리는 소리. 세 번.)"), nullptr, nullptr, TEXT("knock3"));
	Say(FString(), TEXT("(조금 늦게, 한 번 더.)"), nullptr, nullptr, TEXT("knock1"));
	Say(FString(), TEXT("(문을 열면 아무도 없다. 고개 쪽 어둠에서 바퀴 소리가 아니라 노랫소리가 난다. 박자가 다 틀렸다.)"), nullptr);
	Tell(TEXT("end_knock"), [this] { ShowSummary(); });
}

void ALLRoadGame::ShowSummary()
{
	const int32 Lit = Rules.Count(ELLLamp::Lit);
	FString T = FString::Printf(TEXT("세운 등 열여섯 개 가운데 오늘 밤 켜진 등: %d\n남은 기름: %d병"), Lit, Rules.Oil);
	switch (Rules.Fate)
	{
	case ELLFate::Burned: T += TEXT("\n\n여울은 이제 부를 수 없다.\n문 앞 왼쪽, 안쪽 자리는 비어 있다."); break;
	case ELLFate::Called: T += TEXT("\n\n여울이 난로 앞에서 잔다.\n장화 한 짝이 문 앞 왼쪽, 안쪽에 있다."); break;
	default: T += TEXT("\n\n밤마다 꺼진 등 사이에서 방울 소리가 난다.\n덕산은 문을 열지 않는다."); break;
	}
	T += TEXT("\n\n") + FString(Raid.Spider == ELLSpider::Bound ? TEXT("수레거미는 바퀴 여덟 개가 멈춘 채 길가에 묶여 있다.") : Raid.Spider == ELLSpider::Fled ? FString::Printf(TEXT("수레거미는 바퀴 %d개를 멈춘 채 고개 너머로 달아났다."), Raid.Stopped) : TEXT("수레거미는 아직 등 끝에 앉아 있다."));
	for (const FLLRaid::FPorter& P : Raid.Porters)
		T += TEXT("\n") + Story.NameOf(P.Who) + (P.State == ELLPorter::Safe ? (P.bByBoran ? TEXT("는 보란의 등에 업혀 돌아왔다.") : TEXT("는 촌장의 등불을 따라 돌아왔다.")) : Raid.bBells ? TEXT("의 방울 소리는 멀어졌다. 아직 어둠 속에 있다.") : TEXT("는 아직 돌아오지 않았다."));
	Card(TEXT("첫 불빛"), T, 1e9f, nullptr);
	bWantAsk = true;
	Stage = ELLStage::End;
	Rules.Log(TEXT("end"), FString(FLLLamps::Name(Rules.Fate)) + TEXT(" ") + Raid.Summary());
	SaveJournal();
}

// ---------- 매 순간 ----------

void ALLRoadGame::Tick(float Dt)
{
	AGameModeBase::Tick(Dt);
	if (!Common(Dt)) return;
	Rules.Clock += Dt;
	const FVector At = Player->GetActorLocation();
	LLWorld::MoveSky(Built, At.X);

	// 켜진 길은 걷기 좋고, 짐을 지면 느리다
	float Lit = 0;
	for (int32 i = 0; i < Lamps.Num(); ++i) if (Rules.State[i] == ELLLamp::Lit && Spread < 0) Lit = FLLLamps::Spot(i) + 1500; else if (Rules.State[i] != ELLLamp::Lit) break;
	float Speed = At.X > 100 && At.X < Lit ? 560 : 380;
	if (Cart && Cart->Puller.IsValid()) Speed *= .95f;
	if (Rules.bShoulder) Speed = 380;
	Player->GetCharacterMovement()->MaxWalkSpeed = Speed;

	// 그림자는 가까운 등 둘만 만든다
	for (ALLLamp* L : Lamps) L->SetShadow(FMath::Abs(L->GetActorLocation().X - At.X) < 3400);

	// 켠 만큼 하늘이 아주 조금 밝아지고 해 테두리가 두꺼워진다
	const float Want = Rules.Count(ELLLamp::Lit) / float(FLLLamps::Slots);
	const float Bright = SinceLast < 1e6f && Built.Fill.IsValid() ? FMath::FInterpTo(Built.Fill->Intensity, .028f + .05f * Want, Dt, .6f) : .028f;
	if (Built.Fill.IsValid()) Built.Fill->SetIntensity(Bright);
	if (Built.Corona.IsValid()) Built.Corona->SetActorScale3D(FVector(170 * (1 + .9f * (Bright - .028f) / .05f), 170 * (1 + .9f * (Bright - .028f) / .05f), 1));

	if (Spread > 0)
	{
		Spread += 6500 * Dt;
		for (int32 i = 0; i < Lamps.Num(); ++i) if (FMath::Abs(FLLLamps::Spot(i) - Sky) < Spread) Lamps[i]->Show(ELLLamp::Lit);
		if (Spread > 90000) Spread = -1;
	}
	if (Step == EStep::Build) TickBuild(Dt);
	else if (Stage == ELLStage::Road && Step == EStep::Raid) TickRaid(Dt);
	else if (Stage == ELLStage::Road) TickHunt(Dt);
}

void ALLRoadGame::TickBuild(float Dt)
{
	SinceLast += Dt;
	if (!Rules.IsDone()) return;
	// 관문 G1: 시키지 않아도 뒤를 돌아보는가. 화면에는 아무 말도 하지 않고 기록만 한다.
	const float Yaw = FMath::Abs(FRotator::NormalizeAxis(Player->GetControlRotation().Yaw));
	if (!bLookedBack && SinceLast > 1 && Yaw > 125 && Player->GetActorLocation().X > 70000)
	{
		bLookedBack = true;
		Rules.Log(TEXT("lookback"), FString::Printf(TEXT("%.1f"), SinceLast));
		SinceLast = FMath::Max(SinceLast, 24.f);
	}
	if (!bKnocked && SinceLast > 32 && !IsTalking())
	{
		bKnocked = true;
		Say(FString(), TEXT("(등이 없는 쪽에서 나무 두드리는 소리. 세 번.)"), nullptr, nullptr, TEXT("knock3"));
		Say(FString(), TEXT("(조금 늦게, 한 번 더.)"), nullptr, nullptr, TEXT("knock1"));
		Tell(TEXT("knock"));
	}
	if (Player->GetActorLocation().X < -60)
	{
		Cart->Puller = nullptr;
		Step = EStep::Walk;
		Rules.Log(TEXT("home"));
		if (!bKnocked) { bKnocked = true; }
		Stage = ELLStage::Home;
		Tell(TEXT("home1"), [this] { StartDusk(); });
	}
}

void ALLRoadGame::TickHunt(float Dt)
{
	const FVector Me = Player->GetActorLocation();
	if (Me.X > 250) bOut = true;
	if (bOut && Me.X > 100)
	{
		OnRescued = [this] { if (Rules.Fate == ELLFate::None) Rules.Leave(true); StartMorning(); };
		if (SpendOil(Dt)) return;
	}
	if (bOut && Me.X < -60) { GoHome(); return; }
	if (Step != EStep::Hunt || !Thing.IsValid()) return;

	Stiff = FMath::Max(0.f, Stiff - Dt);
	WalkWait -= Dt;
	const FVector T = Thing->GetActorLocation();
	const float D = FVector::Dist2D(T, Me);
	if (IsStiff() || WalkWait > 0 || D > 2600) return;
	// 등을 보이면 빨라진다. 켜진 등 아래로는 들어오지 않는다.
	const bool bBack = FVector::DotProduct((T - Me).GetSafeNormal2D(), FRotator(0, Player->GetControlRotation().Yaw, 0).Vector()) < 0;
	const float Edge = Rules.Count(ELLLamp::Lit) * FLLLamps::Gap + 1600;
	FVector To = Me;
	if (To.X < Edge) { if (T.X < Edge + 60) { Thing->Stop(); return; } To.X = Edge; }
	Thing->WalkTo(To, (120 + 45 * Rules.Stripped) * (bBack ? 1.7f : 1));
	if (D < 115) Fall();
}

// ---------- 저장 ----------

void ALLRoadGame::Checkpoint(int32 Day)
{
	FLLSave S;
	S.Day = Day; S.Seed = Seed; S.BendFrom = LLWorld::Bend.From; S.BendAmp = LLWorld::Bend.Amp;
	S.bLookedBack = bLookedBack; S.JournalFile = JournalFile; S.Rules = Rules;
	S.Rules.Journal.Reset();
	const bool bOk = S.Write();
	Rules.Log(TEXT("save"), FString::Printf(TEXT("day%d %s"), Day, bOk ? TEXT("ok") : TEXT("fail")));
	SaveJournal();
}

bool ALLRoadGame::Load()
{
	FLLSave S; FString Err;
	if (!FLLSave::Read(S, Err)) { UE_LOG(LogTemp, Warning, TEXT("G3 load failed: %s"), *Err); return false; }
	Rules = S.Rules; Seed = S.Seed; bLookedBack = S.bLookedBack; bKnocked = true;
	if (!S.JournalFile.IsEmpty()) { JournalFile = S.JournalFile; FFileHelper::LoadFileToStringArray(Rules.Journal, *JournalFile); }
	LLWorld::Bend.From = S.BendFrom; LLWorld::Bend.Amp = S.BendAmp;
	PlaceLamps();
	ShowLamps(true);
	for (AActor* A : Placed) if (A) A->SetActorHiddenInGame(true);
	Rules.Log(TEXT("load"), FString::Printf(TEXT("day%d"), S.Day));
	UE_LOG(LogTemp, Display, TEXT("G3 load day%d fate=%s"), S.Day, FLLLamps::Name(Rules.Fate));
	if (S.Day == 2) StartDusk(); else StartMorning();
	return true;
}

// ---------- 사흘째: 수레거미 ----------

TArray<FLLLine> ALLRoadGame::LinesOf(const FString& W) const
{
	TArray<FLLLine> Out;
	auto Add = [&](const FString& Key) { if (const TArray<FLLLine>* L = Book.Find(Key)) Out.Append(*L); };
	if (Step != EStep::Third)
	{
		if (const TArray<FLLLine>* L = Book.Find(Day() + TEXT("_") + W)) Out = *L;
		else if (Step == EStep::Morning && Rules.Fate == ELLFate::Fell) Add(TEXT("day3am_") + W);
		return Out;
	}
	// 거미와 방울 일을 먼저 말하고, 여울 이야기는 그다음이다(덕산의 물음이 늘 마지막이어야 한다)
	const bool bBound = Raid.Spider == ELLSpider::Bound;
	if (W == TEXT("yeondu")) Add(Raid.IsSafe(TEXT("yeonho")) ? TEXT("raid_yeondu_home") : TEXT("raid_yeondu_away"));
	if (W == TEXT("baru")) Add(bBound ? (Rules.Fate == ELLFate::Burned ? TEXT("raid_baru_salt") : TEXT("raid_baru_dark")) : Raid.Spider == ELLSpider::Fled ? TEXT("raid_baru_fled") : TEXT("raid_baru_none"));
	if (W == TEXT("haeon")) Add(bBound ? TEXT("raid_haeon_bound") : TEXT("raid_haeon_loose"));
	if (W == TEXT("nuri") && Raid.Spider == ELLSpider::Fled) Add(TEXT("raid_nuri_fled"));
	if (W == TEXT("boran"))
	{
		if (Raid.BoranHurt()) Add(TEXT("raid_boran_hurt"));
		else for (const FLLRaid::FPorter& P : Raid.Porters) if (P.State == ELLPorter::Safe && P.bByBoran) { Add(TEXT("raid_boran_carried")); break; }
	}
	for (const FLLRaid::FPorter& P : Raid.Porters) if (W == P.Who && P.State == ELLPorter::Safe) Add(TEXT("raid_") + P.Who + (P.bByBoran ? TEXT("_boran") : TEXT("_me")));
	const TArray<FLLLine>* L = Book.Find(Day() + TEXT("_") + W);
	if (!L && Rules.Fate == ELLFate::Fell) L = Book.Find(TEXT("day3_left_") + W);
	if (L) Out.Append(*L);
	return Out;
}

void ALLRoadGame::StartMorning()
{
	Hush();
	Checkpoint(3);
	ShowLamps(false);
	Spread = -1;
	Step = EStep::Morning;
	bGuardHurt = Rules.Fate == ELLFate::Fell;
	// 거미는 켜진 등 끝 너머에 앉았다. 태웠으면 고개 위, 아니면 앞쪽 네 등 너머다.
	int32 Last = -1;
	for (int32 i = 0; i < FLLLamps::Slots; ++i) if (Rules.State[i] == ELLLamp::Lit) Last = i;
	const float SX = FLLLamps::Spot(FMath::Max(Last, 0)) + 5500;
	const bool bSwap = Seed % 2 == 1;   // 어느 쪽이 연호의 방울인지는 판마다 다르다
	BellAt[bSwap ? 1 : 0] = LLWorld::RoadSide(SX - 1400, -2300);
	BellAt[bSwap ? 0 : 1] = LLWorld::RoadSide(SX + 1300, 2300);
	LLWorld::Clear.Reset();
	for (const FVector& B : BellAt)
	{
		LLWorld::Clear.Emplace(LLWorld::Road(B.X), B);
		LLWorld::Clear.Emplace(B, SafeSpot(B));
	}
	PlaceLamps();
	TArray<FString> Who = {TEXT("boran"), TEXT("yeondu"), TEXT("baru"), TEXT("nuri"), TEXT("haeon"), TEXT("deoksan")};
	if (Rules.Fate == ELLFate::Called) Who.Add(TEXT("yeoul"));
	const TCHAR* Note = Rules.Fate == ELLFate::Burned ? TEXT("밤새 바퀴 소리가 났다. 고개 위에 무언가 앉았다.") : TEXT("밤새 바퀴 소리가 났다. 꺼진 등 사이에 무언가 앉았다.");
	Arrive(TEXT("사흘째 아침"), Note, Who, [this] { Built.Hook->SetActorHiddenInGame(false); });
	if (People.Contains(TEXT("yeoul"))) People[TEXT("yeoul")]->Kneel();
	Rules.Log(TEXT("morning"), FString::Printf(TEXT("spider_x=%.0f"), SX));
	Raid = FLLRaid();
	Raid.OnLog = [this](const FString& K, const FString& D) { Rules.Log(K, D); };
	Spider = GetWorld()->SpawnActor<ALLSpider>(LLWorld::Road(SX), FRotator::ZeroRotator);
	Spider->Setup();
	Spider->Circle(LLWorld::Road(SX), 650);
}

FVector ALLRoadGame::SafeSpot(const FVector& From) const
{
	FVector Best = FVector(-150, 0, 0);
	float D = FVector::Dist2D(From, Best);
	for (int32 i = 0; i < Lamps.Num(); ++i)
		if (Rules.State[i] == ELLLamp::Lit && FVector::Dist2D(From, Lamps[i]->GetActorLocation()) < D) { Best = Lamps[i]->GetActorLocation(); D = FVector::Dist2D(From, Best); }
	return Best;
}

void ALLRoadGame::StartRaid()
{
	Step = EStep::Raid; Stage = ELLStage::Road; bOut = false; Stun = 0; ChargeWait = 2; GuardWait = 0; SpiderAway = 0;
	OilFull = OilLeft = 480; Oil = 1; WarnStep = 0; DarkFor = 0;
	Player->SetLantern(true);
	Built.Hook->SetActorHiddenInGame(true); Built.Door->SetActorHiddenInGame(true); Built.Door->SetActorEnableCollision(false);
	if (People.Contains(TEXT("boran"))) { People[TEXT("boran")]->Destroy(); People.Remove(TEXT("boran")); }
	Guard = Spawn(TEXT("boran"), Player->GetActorLocation() + FVector(120, -110, 0), true);
	Guard->Gap = 360;   // 등불 앞을 가리지 않게 한 걸음 뒤에 선다
	Guard->Follow(Player.Get());
	Rules.Log(TEXT("out"), TEXT("raid"));
}

void ALLRoadGame::StartBells()
{
	for (int32 i = 0; i < 2; ++i)
	{
		ALLFigure* F = Spawn(Raid.Porters[i].Who, BellAt[i], true);
		F->Carry(); F->Kneel(); F->LookAt = nullptr;
		Porters.Add(F);
		RingLeft[i] = 1.f + i * 1.6f;
	}
	if (Spider) Spider->Listen(5);
	ChargeWait = FMath::Max(ChargeWait, 6.f);
	Hush();
	Say(FString(), TEXT("(넷째 바퀴가 멈추자 왼쪽 어둠과 오른쪽 어둠에서 따로 방울이 울린다. 소리가 다르다. 거미도 그쪽으로 몸을 돌린다.)"), nullptr);
	Tell(Guard.IsValid() && !bGuardHurt ? TEXT("raid_bells") : TEXT("raid_bells_hurt"));
}

bool ALLRoadGame::CanHook() const
{
	if (Step != EStep::Raid || !Spider || Raid.Spider != ELLSpider::Loose || !Spider->IsFrozen() || Stun > 0) return false;
	// 갈고리는 긴 장대라 다리 사이로 들어가지 않고 건다
	return NearTo(Spider->GetActorLocation(), 500) && Facing(Spider->GetActorLocation(), .45f);
}

int32 ALLRoadGame::PorterHere() const
{
	if (Step != EStep::Raid) return -1;
	for (int32 i = 0; i < Porters.Num(); ++i)
		if (Porters[i].IsValid() && Raid.Porters[i].State == ELLPorter::Out && Raid.BellsOn() && Raid.Boran != i && NearTo(Porters[i]->GetActorLocation(), 330)) return i;
	return -1;
}

void ALLRoadGame::EndRaid(bool bInFall)
{
	Hush();
	if (bInFall) Raid.Fall(); else Raid.Home();
	SaveJournal();
	StartThird();
}

void ALLRoadGame::TickRaid(float Dt)
{
	const FVector Me = Player->GetActorLocation();
	if (Me.X > 250) bOut = true;
	if (Stun > 0 && (Stun -= Dt) <= 0) Player->bFrozen = false;
	if (bOut && Me.X > 100)
	{
		OnRescued = [this] { EndRaid(true); };
		if (SpendOil(Dt)) return;
	}
	if (bOut && Me.X < -60) { EndRaid(false); return; }

	// 방울: 사람마다 박자가 다르다. 아무도 안 가면 멀어진다.
	const bool bWas = Raid.BellsOn();
	Raid.Tick(Dt);
	RingShow -= Dt;
	for (int32 i = 0; i < Porters.Num(); ++i)
	{
		if (!Porters[i].IsValid() || Raid.Porters[i].State != ELLPorter::Out || !Raid.BellsOn()) continue;
		if ((RingLeft[i] -= Dt) > 0) continue;
		RingLeft[i] = i == 0 ? 3.0f : 3.6f;
		UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(i == 0 ? TEXT("bell2") : TEXT("bell1")), BellAt[i] + FVector(0, 0, 60), 1, 1, 0, LLWorld::Falloff(600, 9000));
		LastRing = i; RingShow = 1.7f;
	}
	if (bWas && !Raid.BellsOn())
	{
		for (int32 i = 0; i < Porters.Num(); ++i)
			if (Porters[i].IsValid() && Raid.Porters[i].State == ELLPorter::Faded)
			{
				Porters[i]->Rise(); Porters[i]->bSteps = false;
				Porters[i]->WalkTo(BellAt[i] + (BellAt[i] - LLWorld::Road(BellAt[i].X)).GetSafeNormal2D() * 4000, 140);
				Porters[i]->SetLifeSpan(25);
			}
		Say(FString(), TEXT("(방울 소리가 멀어지다가 끊겼다.)"), nullptr);
	}

	// 데려오는 사람: 켜진 등 밑이나 주점에 앉힌다
	for (int32 i = 0; i < Porters.Num(); ++i)
	{
		ALLFigure* F = Porters[i].Get();
		const ELLPorter St = Raid.Porters[i].State;
		if (!F || (St != ELLPorter::WithMe && St != ELLPorter::WithBoran)) continue;
		const FVector P = F->GetActorLocation(), Safe = SafeSpot(P);
		if (FVector::Dist2D(P, Safe) > 600 && P.X > 0) continue;
		Raid.Settle(i);
		F->Stop(); F->Kneel();
		Tell(TEXT("raid_rest_") + F->Who);
		if (St == ELLPorter::WithBoran && Guard.IsValid()) Guard->Follow(Player.Get());
	}

	// 보란: 보낸 방울에 닿으면 일으켜 켜진 등 밑으로 데려간다
	if (Guard.IsValid() && Raid.Boran >= 0 && Porters.IsValidIndex(Raid.Boran) && Porters[Raid.Boran].IsValid())
	{
		const int32 I = Raid.Boran;
		ALLFigure* F = Porters[I].Get();
		if (Raid.Porters[I].State == ELLPorter::Out && FVector::Dist2D(Guard->GetActorLocation(), F->GetActorLocation()) < 220 && Raid.Reach(I, true))
		{
			RingLeft[I] = 1e9f;
			Tell(TEXT("raid_reach_") + F->Who);
			F->Rise(); F->Pace = 230; F->Follow(Guard.Get());
			Guard->WalkTo(SafeSpot(F->GetActorLocation()) + FVector(0, -160, 0), 210);
		}
	}

	// 거미
	if (!Spider || Raid.Spider != ELLSpider::Loose) return;
	const FVector S = Spider->GetActorLocation();
	const float D = FVector::Dist2D(S, Me);
	// 한 번 붙은 뒤 아무도 붙들지 않으면 달아난다
	SpiderAway = D > 2600 && Raid.Stopped > 0 ? SpiderAway + Dt : 0;
	if (SpiderAway > 15 && Raid.Flee())
	{
		Spider->Run(S + FVector(30000, FMath::Sign(S.Y + .1f) * 4000, 0));
		Say(FString(), TEXT("(바퀴 소리가 고개 쪽으로 멀어진다. 거미가 달아났다.)"), nullptr);
		return;
	}
	ChargeWait -= Dt; GuardWait -= Dt;
	if (!Spider->IsFrozen() && !Spider->IsCharging() && D < 720 && ChargeWait <= 0 && Stun <= 0) { Spider->Charge(Player.Get()); ChargeWait = 4.5f; }
	if (!Spider->IsCharging() || D > 190) return;
	const bool bBlock = Guard.IsValid() && !bGuardHurt && Raid.Boran < 0 && GuardWait <= 0 && !Raid.BoranHurt() && FVector::Dist2D(Guard->GetActorLocation(), Me) < 800;
	Raid.Hit(bBlock);
	Spider->Buck(Me);
	if (bBlock)
	{
		GuardWait = 25;
		Say(FString(), TEXT("(보란이 앞을 막아선다. 거미 다리가 보란의 어깨를 친다.)"), nullptr);
		Tell(Raid.BoranHurt() ? TEXT("raid_hurt") : TEXT("raid_block"));
		return;
	}
	// 걷어차여 넘어진다. 등잔이 기울어 기름이 쏟아진다.
	Player->LaunchCharacter((Me - S).GetSafeNormal2D() * 650 + FVector(0, 0, 220), true, true);
	Player->bFrozen = true; Stun = 1.4f;
	OilLeft -= 45;
	UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("grab")), .6f);
	Say(FString(), TEXT("(거미 다리에 걷어차여 넘어졌다. 등잔이 기울어 기름이 쏟아졌다.)"), nullptr);
}
