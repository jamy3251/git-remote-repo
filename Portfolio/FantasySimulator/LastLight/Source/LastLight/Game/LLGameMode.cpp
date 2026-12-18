#include "Game/LLGameMode.h"
#include "Components/AudioComponent.h"
#include "Components/PointLightComponent.h"
#include "Engine/Engine.h"
#include "Engine/GameViewportClient.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "Game/LLBot.h"
#include "Game/LLFigure.h"
#include "Game/LLPlayer.h"
#include "Game/SLLHud.h"
#include "Kismet/GameplayStatics.h"
#include "Kismet/KismetSystemLibrary.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "PipelineStateCache.h"
#include "Rules/LLRing.h"
#include "Rules/LLSave.h"
#include "Sound/SoundBase.h"

namespace
{
	constexpr float FlareCost = 30, HandRange = 290;
	const TCHAR* DoubtNames[] = {TEXT("boran"), TEXT("baru"), TEXT("nuri"), TEXT("haeon")};
}

ALLGameMode::ALLGameMode()
{
	PrimaryActorTick.bCanEverTick = true;
	DefaultPawnClass = nullptr;
	PlayerControllerClass = ALLController::StaticClass();
}

void ALLGameMode::BeginPlay()
{
	Super::BeginPlay();
	Born = FPlatformTime::Seconds();
	FString Err;
	if (!Story.Load(Err)) { UE_LOG(LogTemp, Fatal, TEXT("%s"), *Err); }
	Built = LLWorld::Build(GetWorld(), Land());

	// 말할 때마다 디스크를 읽어 끊기지 않게 소리를 미리 올린다
	TArray<UObject*> Loaded;
	EngineUtils::FindOrLoadAssetsByPath(TEXT("/Game/Voice"), Loaded, EngineUtils::ATL_Regular);
	EngineUtils::FindOrLoadAssetsByPath(TEXT("/Game/Sfx"), Loaded, EngineUtils::ATL_Regular);
	for (UObject* O : Loaded) Sounds.Add(O);
	UE_LOG(LogTemp, Display, TEXT("G0 sounds %d"), Sounds.Num());

	ALLController* C = Cast<ALLController>(GetWorld()->GetFirstPlayerController());
	ALLPlayer* P = GetWorld()->SpawnActor<ALLPlayer>(LLWorld::StartSpot(), FRotator::ZeroRotator);
	Player = P;
	C->Possess(P);
	C->SetInputMode(FInputModeGameOnly());
	C->bShowMouseCursor = false;

	if (GEngine && GEngine->GameViewport)
	{
		Hud = SNew(SLLHud).Game(this);
		GEngine->GameViewport->AddViewportWidgetContent(Hud.ToSharedRef(), 10);
	}
	if (USoundBase* W = LLWorld::Sound(TEXT("wind")))
	{
		Wind = UGameplayStatics::SpawnSound2D(this, W, .12f);
		if (Wind) Wind->bAutoDestroy = false;
	}
	UGameplayStatics::SpawnSoundAtLocation(this, LLWorld::Sound(TEXT("fire")), FVector(-1090, 0, 50), FRotator::ZeroRotator, .6f, 1, 0, LLWorld::Falloff(200, 1500));

	int32 Seed = static_cast<int32>(FDateTime::Now().GetTicks() & 0x7fffffff);
	FParse::Value(FCommandLine::Get(), TEXT("G0Seed="), Seed);
	FString Policy;
	const bool bBot = FParse::Value(FCommandLine::Get(), TEXT("G0Bot="), Policy);
	if (GetClass() == ALLGameMode::StaticClass() && !bBot && !FParse::Param(FCommandLine::Get(), TEXT("G0"))) ShowMenu();
	else NewRun(Seed);
	if (bBot)
	{
		C->bBot = true;
		GetWorld()->SpawnActor<ALLBot>()->Policy = Policy;
	}
}

void ALLGameMode::EndPlay(const EEndPlayReason::Type Reason)
{
	SaveJournal();
	if (Hud && GEngine && GEngine->GameViewport) GEngine->GameViewport->RemoveViewportWidgetContent(Hud.ToSharedRef());
	Super::EndPlay(Reason);
}

void ALLGameMode::ShowMenu()
{
	Stage = ELLStage::Menu; Fade = FadeTo = .72f; Player->bFrozen = true;
	Player->GetController()->SetControlRotation(FRotator(-4, 180, 0));
	CardTitle = TEXT("마지막 불빛");
	CardText = TEXT("1   부르기: 사흘 밤, 어두운 길에서 아는 사람이 부른다\n2   첫 불빛: 사흘. 길에 등을 세우고, 기름 세 병으로 밤을 넘기고, 수레거미를 만난다");
	const int32 Day = FLLSave::PeekDay();
	if (Day) CardText += Day == 2 ? TEXT("\n3   이어 하기: 첫 불빛, 이튿날 저녁부터") : TEXT("\n3   이어 하기: 첫 불빛, 사흘째 아침부터");
	CardText += TEXT("\n4   첫 고리: 이레. 주점에서 길 넷을 내고, 어느 길을 켤지 밤마다 고른다");
	if (const int32 Ring = FLLRing::PeekDay()) CardText += FString::Printf(TEXT("\n5   이어 하기: 첫 고리, %d일째 아침부터"), Ring);
}

void ALLGameMode::NewRun(int32 Seed)
{
	Run = MakeUnique<FLLRun>(Story, Seed);
	JournalFile = FPaths::ProjectSavedDir() / TEXT("Playlogs") / FString::Printf(TEXT("G0_%s_%d.jsonl"), *FDateTime::Now().ToString(TEXT("%Y%m%d_%H%M%S")), Seed);
	StartEvening();
}

void ALLGameMode::SaveJournal()
{
	if (Run) FFileHelper::SaveStringArrayToFile(Run->Journal, *JournalFile, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
}

void ALLGameMode::Quit()
{
	SaveJournal();
	UKismetSystemLibrary::QuitGame(this, nullptr, EQuitPreference::Quit, false);
}

// ---------- 말 ----------

void ALLGameMode::Say(const FString& Who, const FString& Text, AActor* At, TFunction<void()> Then, const FString& Sound, bool bUnknown)
{
	FLLSay S;
	S.Who = Who; S.Text = Text; S.At = At; S.Then = MoveTemp(Then); S.Sound = Sound; S.bUnknown = bUnknown;
	Queue.Add(MoveTemp(S));
	if (Queue.Num() == 1) Begin(Queue[0]);
}

void ALLGameMode::Voice(int32 V, const FString& Text, const FString& Sound, TFunction<void()> Then)
{
	Say(Run->Target(), Text, Figures.IsValidIndex(V) ? Figures[V].Get() : nullptr, MoveTemp(Then), Sound, true);
}

void ALLGameMode::Hush()
{
	if (Talking.IsValid()) Talking->Stop();
	Queue.Reset();
}

void ALLGameMode::Begin(FLLSay& S)
{
	USoundBase* W = nullptr;
	if (!S.Sound.IsEmpty()) W = LLWorld::Sound(S.Sound);
	else if (!S.Who.IsEmpty()) W = LLWorld::Sound(FLLStory::VoiceId(S.Who, S.Text), true);
	// 소리가 없어도 같은 속도로 진행한다
	S.Dur = FMath::Max(1.3f, W ? W->GetDuration() + .35f : .7f + S.Text.Len() * .085f);
	if (!W) return;
	if (S.At.IsValid())
		Talking = UGameplayStatics::SpawnSoundAtLocation(this, W, S.At->GetActorLocation() + FVector(0, 0, 150), FRotator::ZeroRotator, 1, 1, 0, LLWorld::Falloff(S.bUnknown ? 700 : 400, S.bUnknown ? 6000 : 2500));
	else Talking = UGameplayStatics::SpawnSound2D(this, W);
}

// ---------- 저녁 ----------

ALLFigure* ALLGameMode::Spawn(const FString& Who, FVector At, bool bSteps)
{
	At.Z = LLWorld::Height(At.X);
	const FVector To = Player->GetActorLocation() - At;
	ALLFigure* F = GetWorld()->SpawnActor<ALLFigure>(At, FRotator(0, To.Rotation().Yaw, 0));
	F->Setup(Who, bSteps);
	F->LookAt = Player.Get();
	return F;
}

void ALLGameMode::Card(const FString& Title, const FString& Text, float Hold, TFunction<void()> Then)
{
	Stage = ELLStage::Card;
	CardTitle = Title; CardText = Text; CardLeft = Hold; CardThen = MoveTemp(Then);
	FadeTo = 1; Fade = 1;
	Player->bFrozen = true;
}

void ALLGameMode::StartEvening()
{
	if (Run->IsOver()) { ShowEnd(); return; }
	const FLLEvening& E = Story.Evenings[Run->Night() - 1];
	Card(E.Title, E.Note, 4.f, [this] { BeginEvening(); });
	ClearRoad();
	for (const auto& P : People) if (P.Value.IsValid()) P.Value->Destroy();
	People.Reset(); Served.Reset(); LineAt.Reset();
	for (AActor* A : Placed) if (A) A->Destroy();
	Placed.Reset();
	Player->SetLantern(false); Player->SetBowl(false); Player->Flame = 1;
	Player->SetActorLocation(LLWorld::StartSpot());
	Player->GetController()->SetControlRotation(FRotator(-4, 180, 0));
	for (const FString& W : Run->AtTable()) People.Add(W, Spawn(W, LLWorld::SeatOf(W), true));
	Built.Door->SetActorHiddenInGame(false); Built.Door->SetActorEnableCollision(true);
	Built.Hook->SetActorHiddenInGame(false);
	for (int32 i = 0; i < Built.Bowls.Num(); ++i) Built.Bowls[i]->SetActorHiddenInGame(i >= People.Num());
}

void ALLGameMode::BeginEvening()
{
	Stage = ELLStage::Evening; FadeTo = 0; Player->bFrozen = false; bOut = bEncounter = false;
	if (Run->Night() == 1) Say(FString(), TEXT("조리대에서 국을 들어 한 사람씩 갖다 주자. 먹기 시작하면 말이 나온다."), nullptr);
}

bool ALLGameMode::Near(const FVector& P, float Range) const
{
	const FVector D = P - Player->Eye();
	return D.Size2D() < Range && FVector::DotProduct(D.GetSafeNormal(), Player->GetControlRotation().Vector()) > .78f;
}

FString ALLGameMode::FocusPerson() const
{
	FString Best;
	float Dot = .80f;
	for (const auto& P : People)
	{
		if (!P.Value.IsValid()) continue;
		const FVector D = P.Value->GetActorLocation() + FVector(0, 0, 135) - Player->Eye();
		const float X = FVector::DotProduct(D.GetSafeNormal(), Player->GetControlRotation().Vector());
		if (D.Size2D() < 270 && X > Dot) { Dot = X; Best = P.Key; }
	}
	return Best;
}

FString ALLGameMode::Prompt() const
{
	if (bQuitAsk) return TEXT("Esc 계속하기     X 끝내기");
	if (Stage == ELLStage::Menu) return TEXT("숫자로 고르기     Esc 끝내기");
	if (Stage == ELLStage::End) return TEXT("E 처음부터 다시");
	if (Stage == ELLStage::Dark) return RescueStep == 1 ? TEXT("E 대답한다") : TEXT("");
	if (Stage == ELLStage::Evening)
	{
		const FString W = FocusPerson();
		if (!W.IsEmpty())
		{
			const FString Name = Story.NameOf(W);
			if (!Served.Contains(W)) return Player->bBowl ? TEXT("E ") + Name + TEXT("에게 국을 준다") : Name + TEXT(" (아직 국이 없다)");
			if (IsTalking()) return TEXT("E 넘기기");
			return LineAt.FindRef(W) < Run->LinesFor(W).Num() ? TEXT("E ") + Name + TEXT(" 이야기를 더 듣는다") : FString();
		}
		if (!Player->bBowl && Served.Num() < People.Num() && Near(LLWorld::TraySpot(), 260)) return TEXT("E 국그릇을 든다");
		if (Near(LLWorld::HookSpot(), 260)) return Player->bBowl ? TEXT("국부터 내려놓자") : TEXT("E 등을 들고 나간다 (오늘 저녁은 끝난다)");
	}
	if (Stage == ELLStage::Road && bEncounter && !bDoubt)
	{
		if (CanHand()) return TEXT("E 손을 내민다     F 등을 높이 든다");
		if (Aimed() >= 0) return TEXT("F 등을 높이 든다");
	}
	return FString();
}

void ALLGameMode::Use()
{
	if (bQuitAsk) return;
	if (Stage == ELLStage::End) { NewRun(FMath::Rand()); return; }
	if (Stage == ELLStage::Dark && RescueStep == 1)
	{
		RescueStep = 2;
		Say(Story.Rescue[1].Speaker, Story.Rescue[1].Text, nullptr, [this] { if (OnRescued) OnRescued(); else FinishNight(true); });
		return;
	}
	if (Stage == ELLStage::Evening)
	{
		const FString W = FocusPerson();
		if (!W.IsEmpty())
		{
			if (IsTalking())
			{
				if (Queue[0].Age > .4f) { if (Talking.IsValid()) Talking->Stop(); Queue[0].Age = Queue[0].Dur; }
				return;
			}
			if (!Served.Contains(W))
			{
				if (!Player->bBowl) return;
				Player->SetBowl(false); Served.Add(W); Run->Serve(W);
				UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("bowl")), LLWorld::BowlOf(W));
				Placed.Add(LLWorld::Shape(GetWorld(), TEXT("Cylinder"), LLWorld::BowlOf(W), {24, 24, 10}, LLWorld::Flat({.36f, .20f, .11f}, .5f), FRotator::ZeroRotator, false));
			}
			const TArray<FLLLine> L = Run->LinesFor(W);
			int32& I = LineAt.FindOrAdd(W);
			if (!L.IsValidIndex(I)) return;
			const FLLLine Line = L[I++];
			Run->Hear(Line);
			Say(W, Line.Text, People[W].Get());
			return;
		}
		if (!Player->bBowl && Served.Num() < People.Num() && Near(LLWorld::TraySpot(), 260))
		{
			Player->SetBowl(true);
			const int32 Left = People.Num() - Served.Num() - 1;
			if (Built.Bowls.IsValidIndex(Left)) Built.Bowls[Left]->SetActorHiddenInGame(true);
			return;
		}
		if (!Player->bBowl && !IsTalking() && Near(LLWorld::HookSpot(), 260)) StartNight();
		return;
	}
	if (Stage == ELLStage::Road && CanHand() && !bDoubt)
	{
		const int32 V = Aimed();
		const bool bReal = Run->Hand(V) == ELLResult::Saved;
		const FLLRoad& R = Story.Road[Run->Target()];
		Hush();
		if (!bReal)
		{
			Player->bFrozen = true;
			Voice(V, R.TakenFake, FString(), [this] { Blackout(); });
			return;
		}
		Stage = ELLStage::Escort; WalkChat = 9; WalkLine = 0;
		Figures[V]->Follow(Player.Get());
		for (const FString& T : R.Taken) Voice(V, T);
		for (int32 i = 0; i < Figures.Num(); ++i)
		{
			if (i == V || !Figures[i].IsValid()) continue;
			TWeakObjectPtr<ALLFigure> Other = Figures[i];
			Voice(i, R.Left, FString(), [this, Other]
			{
				if (!Other.IsValid()) return;
				UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("gone")), Other->GetActorLocation(), 1, 1, 0, LLWorld::Falloff(500, 4000));
				Other->Destroy();
			});
		}
	}
}

// ---------- 밤 ----------

void ALLGameMode::StartNight()
{
	Run->StartNight();
	Stage = ELLStage::Road; bEncounter = bDoubt = bOut = false;
	OilLeft = OilFull; Oil = 1; WarnStep = 0; DarkFor = 0;
	MeetAt = FMath::FRandRange(7200.f, 11500.f);
	Player->SetLantern(true);
	Built.Hook->SetActorHiddenInGame(true); Built.Door->SetActorHiddenInGame(true); Built.Door->SetActorEnableCollision(false);
	Say(FString(), Run->Night() == 1 ? TEXT("길은 하나다. 기름이 떨어지기 전에 돌아와야 한다.") : TEXT("문이 열렸다."), nullptr);
}

void ALLGameMode::Meet()
{
	bEncounter = true; bNotebook = true;
	const FVector P = Player->GetActorLocation();
	const float Side = FMath::RandBool() ? 1 : -1;
	const FLLRoad& R = Story.Road[Run->Target()];
	for (int32 i = 0; i < Run->Voices.Num(); ++i)
		Figures.Add(Spawn(Run->Target(), P + FVector(1250, (i == 0 ? Side : -Side) * 480, 0), Run->Voices[i].bReal));
	if (Figures.Num() == 1) { for (const FString& T : R.Far) Voice(0, T); }
	else for (int32 i = 0; i < 2; ++i) Voice(i, R.Far[i]);
	Run->Log(TEXT("meet"), FString());
}

int32 ALLGameMode::Aimed() const
{
	if (Stage != ELLStage::Road || !Run) return -1;
	int32 Best = -1;
	float Dot = -.2f;
	for (int32 i = 0; i < Figures.Num(); ++i)
	{
		if (!Figures[i].IsValid() || Run->Voices[i].bGone) continue;
		const FVector D = (Figures[i]->GetActorLocation() - Player->GetActorLocation()) * FVector(1, 1, 0);
		const float X = FVector::DotProduct(D.GetSafeNormal(), FRotator(0, Player->GetControlRotation().Yaw, 0).Vector());
		if (D.Size() < 4000 && X > Dot) { Dot = X; Best = i; }
	}
	return Best;
}

bool ALLGameMode::CanHand() const
{
	const int32 V = Aimed();
	return V >= 0 && FVector::Dist2D(Figures[V]->GetActorLocation(), Player->GetActorLocation()) < HandRange && !Run->Voices[V].bDoubtPending;
}

void ALLGameMode::StepCloser(int32 V)
{
	if (!Figures.IsValidIndex(V) || !Figures[V].IsValid() || Run->Voices[V].bGone) return;
	static const float Ring[] = {1100, 820, 620, 480, 400};
	const FVector P = Player->GetActorLocation();
	const FVector D = (Figures[V]->GetActorLocation() - P) * FVector(1, 1, 0);
	const float Want = FMath::Min(D.Size(), Ring[FMath::Min(Run->Voices[V].AskCount, 4)]);
	// 둘이 서로를 지나치지 않게 자기 쪽에서만 조금 움직인다
	const float Turn = FMath::FRandRange(8.f, 24.f) * (FMath::RandBool() ? 1.f : -1.f) * (Figures.Num() > 1 ? .4f : 1.f);
	FVector To = P + D.GetSafeNormal().RotateAngleAxis(Turn, FVector::UpVector) * Want;
	// 가까이 오면 갈대에서 길로 나온다. 얼굴을 볼 수 있어야 고를 수 있다.
	const float Mid = LLWorld::Road(To.X).Y, Wide = Want > 900 ? 420 : 190;
	To.Y = FMath::Clamp(To.Y, Mid - Wide, Mid + Wide);
	Figures[V]->WalkTo(To, 165);
}

void ALLGameMode::Number(int32 I)
{
	if (Stage == ELLStage::Menu && !bQuitAsk)
	{
		if (I == 0) NewRun(static_cast<int32>(FDateTime::Now().GetTicks() & 0x7fffffff));
		if (I == 1) UGameplayStatics::OpenLevel(this, TEXT("L_Road"), true, TEXT("game=/Script/LastLight.LLRoadGame"));
		if (I == 2 && FLLSave::PeekDay()) UGameplayStatics::OpenLevel(this, TEXT("L_Road"), true, TEXT("game=/Script/LastLight.LLRoadGame?load"));
		if (I == 3) UGameplayStatics::OpenLevel(this, TEXT("L_Road"), true, TEXT("game=/Script/LastLight.LLRingGame"));
		if (I == 4 && FLLRing::PeekDay()) UGameplayStatics::OpenLevel(this, TEXT("L_Road"), true, TEXT("game=/Script/LastLight.LLRingGame?load"));
		return;
	}
	if (Stage != ELLStage::Road || !bEncounter || IsTalking() || bQuitAsk) return;
	const int32 V = Aimed();
	if (V < 0) return;
	const FLLRoad& R = Story.Road[Run->Target()];
	if (bDoubt)
	{
		if (I >= UE_ARRAY_COUNT(DoubtNames)) return;
		const FString Who = DoubtNames[I];
		const bool bReal = Run->Voices[V].bReal, bOk = Run->AnswerDoubt(V, Who);
		bDoubt = false;
		Say(TEXT("나"), Story.NameOf(Who) + TEXT("한테 줬지."), nullptr);
		Voice(V, !bReal ? R.DoubtFake : bOk ? R.DoubtOk : R.DoubtBad, FString(), [this, V, bOk]
		{
			if (bOk || !Figures.IsValidIndex(V) || !Figures[V].IsValid()) { StepCloser(V); return; }
			const FVector P = Player->GetActorLocation();
			Figures[V]->WalkTo(P + (Figures[V]->GetActorLocation() - P).GetSafeNormal2D() * 1150, 260);
		});
		return;
	}
	const TArray<FString> Calls = Run->Calls();
	if (!Calls.IsValidIndex(I)) return;
	const FString Fact = Calls[I];
	const FLLFact& F = Story.Facts[Fact];
	Say(TEXT("나"), F.Call, nullptr, [this, V, Fact]
	{
		if (Stage != ELLStage::Road || !Run->Voices.IsValidIndex(V) || Run->Voices[V].bGone) return;
		const FLLReply A = Run->Ask(V, Fact);
		Voice(V, A.Text, A.Sound, [this, V]
		{
			if (Stage != ELLStage::Road) return;
			if (!Run->WantsDoubt(V)) { StepCloser(V); return; }
			Run->BeginDoubt(V);
			Voice(V, Story.Road[Run->Target()].Doubt, FString(), [this] { bDoubt = Stage == ELLStage::Road; });
		});
	}, F.CallSound);
}

void ALLGameMode::RaiseLight()
{
	if (Stage != ELLStage::Road || !bEncounter || bQuitAsk || Player->bFrozen) return;
	const int32 V = Aimed();
	if (V < 0) return;
	Player->Flare(); OilLeft -= FlareCost; bDoubt = false;
	UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")), .7f);
	const bool bReal = Run->Voices[V].bReal;
	Run->Repel(V);
	const FLLRoad& R = Story.Road[Run->Target()];
	Hush();
	ALLFigure* A = Figures[V].Get();
	if (bReal)
	{
		Voice(V, R.Glare);
		const FVector P = Player->GetActorLocation();
		A->LookAt = nullptr;
		A->WalkTo(P + (A->GetActorLocation() - P).GetSafeNormal2D() * 5200, 560);
		A->SetLifeSpan(9);
		Say(FString(), TEXT("(자갈을 박차고 뛰어가는 소리. 우는 소리가 멀어진다.)"), nullptr);
		return;
	}
	TWeakObjectPtr<ALLFigure> W = A;
	Voice(V, R.GlareFake, FString(), [this, W]
	{
		if (!W.IsValid()) return;
		const FVector At = W->GetActorLocation();
		UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("gone")), At, 1, 1, 0, LLWorld::Falloff(500, 4000));
		Placed.Add(LLWorld::Shape(GetWorld(), TEXT("Cube"), At + FVector(0, 0, 4), {22, 11, 4}, LLWorld::Flat({.035f, .13f, .33f}), FRotator(0, 30, 0), false));
		W->Collapse();
	});
	Say(FString(), TEXT("(옷이 비어서 주저앉는다. 자갈 위에 젖은 장갑 한 짝이 남았다.)"), nullptr);
}

void ALLGameMode::Blackout()
{
	Stage = ELLStage::Dark;
	Player->bFrozen = true; Player->SetLantern(false);
	FadeTo = 1; Fade = FMath::Max(Fade, .75f);
	CardTitle.Reset(); CardText.Reset(); bDoubt = false;
	UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("grab")));
	if (Run) Run->Log(TEXT("blackout"), FString());
	RescueStep = 0; Wait = 3.2f;
}

void ALLGameMode::ClearRoad()
{
	for (const auto& F : Figures) if (F.IsValid()) F->Destroy();
	Figures.Reset(); bEncounter = bDoubt = false;
}

void ALLGameMode::FinishNight(bool bCollapsed)
{
	const FString Who = Run->Target();
	const ELLResult R = Run->EndNight(bCollapsed);
	SaveJournal();
	if (R != ELLResult::Saved || bCollapsed) { StartEvening(); return; }

	Stage = ELLStage::Home;
	for (const auto& X : Figures)
	{
		if (!X.IsValid()) continue;
		X->WalkTo(LLWorld::SeatOf(Who) * FVector(1, .55f, 0), 190);
		People.Add(Who, X);
		break;
	}
	Figures.Reset();
	for (const FLLLine& L : Story.Home[Who])
	{
		const TWeakObjectPtr<ALLFigure>* At = People.Find(L.Speaker);
		if (At) Say(L.Speaker, L.Text, At->Get());   // 그 자리에 없는 사람의 말은 나오지 않는다
	}
	Say(FString(), TEXT("국그릇이 하나 더 놓였다."), nullptr, [this] { StartEvening(); });
}

void ALLGameMode::ShowEnd()
{
	ClearRoad();
	FString At, Gone;
	for (const FString& W : Run->AtTable()) At += (At.IsEmpty() ? TEXT("") : TEXT(", ")) + Story.NameOf(W);
	for (const TCHAR* W : {TEXT("soeun"), TEXT("haeon"), TEXT("nuri")})
		if (!Run->IsHome(W)) Gone += (Gone.IsEmpty() ? TEXT("") : TEXT(", ")) + Story.NameOf(W);
	FString T = TEXT("오늘 식탁에 앉은 사람: ") + At;
	if (!Gone.IsEmpty()) T += TEXT("\n아직 부르는 소리가 들리는 사람: ") + Gone;
	const FLLLine Recap = Run->RecapLine();
	if (!Recap.Text.IsEmpty()) T += TEXT("\n\n") + Story.NameOf(Recap.Speaker) + TEXT(": ") + Recap.Text;
	Card(TEXT("사흘 밤이 지났다"), T, 1e9f, nullptr);
	Stage = ELLStage::End;
	Run->Log(TEXT("end"), FString());
	SaveJournal();
}

// ---------- 매 순간 ----------

bool ALLGameMode::Common(float Dt)
{
	if (!Player.IsValid() || bQuitAsk || Stage == ELLStage::Menu) return false;
	Fade = FMath::FInterpConstantTo(Fade, FadeTo, Dt, FadeTo > Fade ? 1.6f : .7f);
	if (Stage == ELLStage::Card)
	{
		CardLeft -= Dt;
		// 실행 파일을 처음 켜면 그래픽 파이프라인을 만드는 동안 벽과 사람이 그려지지 않는다. 준비될 때까지 제목을 띄워 둔다.
		if (CardLeft <= 0 && !bWarm)
		{
			const double Wall = FPlatformTime::Seconds() - Born;
			bWarm = Wall > 30 || (Wall > 4 && PipelineStateCache::NumActivePrecacheRequests() == 0);
			if (!bWarm) return false;
			UE_LOG(LogTemp, Display, TEXT("G0 warm after %.1fs"), Wall);
		}
		if (CardLeft <= 0 && CardThen) { TFunction<void()> F = MoveTemp(CardThen); CardThen = nullptr; F(); }
		return false;
	}

	if (Queue.Num())
	{
		Queue[0].Age += Dt;
		if (Queue[0].Age >= Queue[0].Dur)
		{
			TFunction<void()> Then = MoveTemp(Queue[0].Then);
			Queue.RemoveAt(0);
			if (Queue.Num()) Begin(Queue[0]);
			if (Then) Then();
		}
	}

	const float X = Player->GetActorLocation().X;
	if (Wind) Wind->SetVolumeMultiplier(FMath::FInterpTo(Wind->VolumeMultiplier, X > 30 ? .55f : .12f, Dt, 2));
	if (Stage == ELLStage::Dark)
	{
		Wait -= Dt;
		if (Wait <= 0 && RescueStep == 0) { RescueStep = 1; Say(Story.Rescue[0].Speaker, Story.Rescue[0].Text, nullptr); }
		return false;
	}
	return Stage != ELLStage::End;
}

bool ALLGameMode::SpendOil(float Dt)
{
	OilLeft -= Dt; Oil = FMath::Clamp(OilLeft / OilFull, 0.f, 1.f);
	Player->Flame = OilLeft <= 0 ? 0 : FMath::Clamp(OilLeft / 90.f, .18f, 1.f);
	if (WarnStep == 0 && OilLeft < 90) { WarnStep = 1; Say(FString(), TEXT("(등불이 가늘어졌다.)"), nullptr); }
	if (WarnStep == 1 && OilLeft < 35) { WarnStep = 2; Say(FString(), TEXT("(심지 타는 냄새가 난다. 곧 꺼진다.)"), nullptr); }
	if (OilLeft <= 0 && (DarkFor += Dt) > 14) { Hush(); Blackout(); return true; }
	return false;
}

void ALLGameMode::Tick(float Dt)
{
	Super::Tick(Dt);
	if (!Run) return;
	if (!bQuitAsk) Run->Clock += Dt;
	if (!Common(Dt) || (Stage != ELLStage::Road && Stage != ELLStage::Escort)) return;
	const float X = Player->GetActorLocation().X;

	if (X > 250) bOut = true;
	if (bOut && X > 100 && SpendOil(Dt)) return;
	if (Stage == ELLStage::Road && !bEncounter && X > MeetAt && !IsTalking()) Meet();
	if (Stage == ELLStage::Escort && !IsTalking())
	{
		WalkChat -= Dt;
		const TArray<FString>& W = Story.Road[Run->Target()].Walk;
		if (WalkChat <= 0 && W.IsValidIndex(WalkLine))
		{
			for (const auto& F : Figures) if (F.IsValid()) { Say(Run->Target(), W[WalkLine], F.Get()); break; }
			++WalkLine; WalkChat = 5;
		}
	}
	if (bOut && X < -90) { Hush(); FinishNight(false); }
}

// ---------- 글 ----------

FString ALLGameMode::Direction(const AActor* A) const
{
	if (!A) return TEXT("어둠 속");
	const float Yaw = FRotator::NormalizeAxis((A->GetActorLocation() - Player->GetActorLocation()).Rotation().Yaw - Player->GetControlRotation().Yaw);
	const float M = FVector::Dist2D(A->GetActorLocation(), Player->GetActorLocation()) / 100;
	const TCHAR* S = TEXT("앞");
	if (FMath::Abs(Yaw) > 140) S = TEXT("뒤");
	else if (Yaw > 70) S = TEXT("오른쪽");
	else if (Yaw > 22) S = TEXT("오른쪽 앞");
	else if (Yaw < -70) S = TEXT("왼쪽");
	else if (Yaw < -22) S = TEXT("왼쪽 앞");
	return FString(S) + (M > 9 ? TEXT(" 멀리") : M < 4 ? TEXT(" 가까이") : TEXT(""));
}

FString ALLGameMode::Caption() const
{
	if (Queue.Num())
	{
		const FLLSay& S = Queue[0];
		if (S.Who.IsEmpty()) return S.Text;
		if (S.bUnknown && Stage != ELLStage::Escort) return TEXT("[") + Direction(S.At.Get()) + TEXT("]  ") + S.Text;
		return (S.Who == TEXT("나") ? S.Who : Story.NameOf(S.Who)) + TEXT("   ") + S.Text;
	}
	if (Stage == ELLStage::Road)
	{
		// 소리를 못 듣는 환경에도 같은 단서를 준다. 빈것이 걸을 때는 아무 말도 나오지 않는다.
		for (const auto& F : Figures)
			if (F.IsValid() && F->bMoving && F->bSteps) return TEXT("(") + Direction(F.Get()) + TEXT(", 자갈 밟는 소리)");
	}
	return FString();
}

FString ALLGameMode::Choices() const
{
	if (!bDoubt || IsTalking()) return FString();
	FString Out = TEXT("첫날 저녁, 국을 제일 먼저 준 사람\n");
	for (int32 i = 0; i < UE_ARRAY_COUNT(DoubtNames); ++i) Out += FString::Printf(TEXT("\n%d   %s"), i + 1, *Story.NameOf(DoubtNames[i]));
	return Out;
}

FString ALLGameMode::Notebook() const
{
	if (!bNotebook || !Run || bDoubt || (Stage != ELLStage::Evening && Stage != ELLStage::Road)) return FString();
	const bool bAsk = Stage == ELLStage::Road && bEncounter;
	const TArray<FString> C = Run->Calls();
	if (!C.Num()) return Stage == ELLStage::Road ? TEXT("수첩\n\n적힌 것이 없다.") : TEXT("");
	// 내용은 적지 않는다. 무슨 말을 들었는지는 플레이어가 기억해야 한다.
	FString Out = Story.NameOf(Run->Target()) + (bAsk ? TEXT("에게 던질 말\n") : TEXT(" 이야기\n"));
	for (int32 i = 0; i < C.Num(); ++i)
	{
		const FLLFact& F = Story.Facts[C[i]];
		FString From;
		if (F.bPublic) From = TEXT("벽보");
		else for (const FString& S : Run->Sources(C[i])) From += (From.IsEmpty() ? TEXT("") : TEXT("·")) + Story.NameOf(S);
		Out += bAsk ? FString::Printf(TEXT("\n%d   %s  (%s)"), i + 1, *F.Topic, *From) : FString::Printf(TEXT("\n%s  (%s)"), *F.Topic, *From);
	}
	return Out;
}
