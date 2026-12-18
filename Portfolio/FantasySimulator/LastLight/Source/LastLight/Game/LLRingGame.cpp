#include "Game/LLRingGame.h"
#include "Components/AudioComponent.h"
#include "Components/LightComponent.h"
#include "Components/PointLightComponent.h"
#include "Engine/PointLight.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "Game/LLFigure.h"
#include "Game/LLPlayer.h"
#include "Game/LLProps.h"
#include "Game/LLRingBot.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "Kismet/GameplayStatics.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"

using namespace LLRingMap;
using R = FLLRing;

namespace
{
	constexpr float FlareOil = 30, StiffFor = 3.2f, BellCycle = 40, BellRing = 14, HandReach = 290;
	const TCHAR* Tells[] = {TEXT("truth"), TEXT("lie"), TEXT("silence")};
	const TCHAR* Regulars[] = {TEXT("boran"), TEXT("baru"), TEXT("nuri"), TEXT("haeon"), TEXT("deoksan"), TEXT("yeondu")};
	const TCHAR* Returnees[] = {TEXT("yeoul"), TEXT("galmae"), TEXT("yeonho"), TEXT("pau"), TEXT("soeun")};
	// 이어진 길에서 저녁 먹으러 오는 두 사람
	const TCHAR* Diners[R::Roads][2] = {{TEXT("eungyeol"), TEXT("garam")}, {TEXT("tuga"), TEXT("kum")}, {TEXT("mulsae"), TEXT("duru")}, {TEXT("sori"), TEXT("darae")}};
	// 낮에 구역에 있는 사람. 첫째가 만나면 길이 열리는 사람이다
	const TCHAR* Zone[R::Roads][4] = {{TEXT("eungyeol"), TEXT("garam"), TEXT("seorim"), nullptr}, {TEXT("tuga"), TEXT("kum"), TEXT("oreu"), TEXT("dengi")},
		{TEXT("mulsae"), TEXT("duru"), TEXT("danbi"), nullptr}, {TEXT("neoul"), TEXT("sori"), TEXT("darae"), nullptr}};
	const TCHAR* Sellers[R::Roads][4] = {{TEXT("eungyeol"), TEXT("garam"), TEXT("seorim"), nullptr}, {TEXT("tuga"), TEXT("oreu"), TEXT("kum"), TEXT("dengi")},
		{TEXT("duru"), TEXT("danbi"), TEXT("mulsae"), nullptr}, {TEXT("neoul"), TEXT("darae"), TEXT("sori"), nullptr}};
	const TCHAR* DayName[] = {TEXT(""), TEXT("첫날"), TEXT("이튿날"), TEXT("사흘째"), TEXT("나흘째"), TEXT("닷새째"), TEXT("엿새째"), TEXT("이레째")};

	void ShowTree(AActor* A, bool bShow)
	{
		if (!A) return;
		A->SetActorHiddenInGame(!bShow); A->SetActorEnableCollision(bShow);
		TArray<AActor*> Kids; A->GetAttachedActors(Kids);
		for (AActor* K : Kids) ShowTree(K, bShow);
	}

	AActor* MakeDeer(UWorld* W, const FVector& At, int32 I)
	{
		AActor* Root = W->SpawnActor<AActor>(At, FRotator::ZeroRotator);
		USceneComponent* RC = NewObject<USceneComponent>(Root); Root->SetRootComponent(RC); RC->RegisterComponent();
		Root->SetActorLocation(At);
		UMaterialInterface* Hide = LLWorld::Flat({.10f, .075f, .05f}), *Bone = LLWorld::Flat({.30f, .27f, .22f});
		auto Add = [&](const TCHAR* K, FVector P, FVector S, UMaterialInterface* M, FRotator Rot = FRotator::ZeroRotator)
		{ AActor* X = LLWorld::Shape(W, K, At + P, S, M, Rot, false); X->AttachToActor(Root, FAttachmentTransformRules::KeepWorldTransform); };
		Add(TEXT("Cube"), {0, 0, 105}, {120, 42, 48}, Hide);
		Add(TEXT("Cube"), {62, 0, 150}, {22, 22, 70}, Hide, FRotator(-25, 0, 0));
		Add(TEXT("Cube"), {82, 0, 185}, {38, 18, 20}, Hide);
		for (float X : {-45.f, 45.f}) for (float Y : {-15.f, 15.f}) Add(TEXT("Cylinder"), {X, Y, 42}, {9, 9, 84}, Hide);
		for (float Y : {-1.f, 1.f})
		{
			Add(TEXT("Cylinder"), {72, Y * 12, 215}, {4, 4, 50}, Bone, FRotator(0, 0, Y * 25));
			Add(TEXT("Cylinder"), {78, Y * 24, 236}, {3, 3, 28}, Bone, FRotator(30, 0, Y * 40));
		}
		// 뿔에 걸린 반지
		Add(TEXT("Cylinder"), {74, 15, 226}, {10, 10, 2}, LLWorld::Glow({2.2f, 1.6f, .5f}), FRotator(90, 0, 0));
		Root->SetActorRotation(FRotator(0, I * 73.f, 0));
		return Root;
	}
}

LLWorld::FLand ALLRingGame::Land() const { LLWorld::FLand L; L.bRing = true; return L; }
bool ALLRingGame::Facing(const FVector& P, float Dot) const { return FVector::DotProduct((P - Player->GetActorLocation()).GetSafeNormal2D(), FRotator(0, Player->GetControlRotation().Yaw, 0).Vector()) > Dot; }
bool ALLRingGame::NearTo(const FVector& P, float Range) const { return FVector::Dist2D(P, Player->GetActorLocation()) < Range; }
bool ALLRingGame::IsOutside() const { return Player.IsValid() && !InTavern(Player->GetActorLocation()); }
bool ALLRingGame::BellRings() const { return FMath::Fmod(BellClock, BellCycle) < BellRing; }
bool ALLRingGame::PlayOk(int32 Road) const
{
	switch (Road)
	{
	case R::N: return BellRings() && FMath::Abs(Sway) < 60;
	case R::E: return bDeerDone || Rules.Road[R::E].bMet;
	case R::S: return bFerryDone || Rules.Road[R::S].bMet;
	default: return Rules.Road[R::W].bMet;
	}
}
bool ALLRingGame::InPenAll() const
{
	for (const auto& D : Deer) if (!D.IsValid() || !InPen(D->GetActorLocation())) return false;
	return Deer.Num() > 0;
}
FLLRing::FHollow* ALLRingGame::Hollow() { return NightKind == R::ENight::Hollow0 ? &Rules.Hollows[0] : NightKind == R::ENight::Hollow1 ? &Rules.Hollows[1] : nullptr; }

void ALLRingGame::NewRun(int32 InSeed)
{
	Seed = InSeed;
	FString Err;
	if (!Story.LoadRoad(Book, Err) || !Story.LoadRing(Book, Err)) { UE_LOG(LogTemp, Fatal, TEXT("%s"), *Err); }
	for (const auto& F : Story.Facts) if (F.Value.bPublic) Public.Add(F.Key);
	FParse::Value(FCommandLine::Get(), TEXT("G4Day="), DayLen);
	JournalFile = FPaths::ProjectSavedDir() / TEXT("Playlogs") / FString::Printf(TEXT("G4_%s_%d.jsonl"), *FDateTime::Now().ToString(TEXT("%Y%m%d_%H%M%S")), Seed);
	LLRingMap::Build(GetWorld(), Ring);
	for (int32 r = 0; r < R::Roads; ++r)
		for (int32 i = 0; i < R::Slots; ++i)
		{
			ALLLamp* L = GetWorld()->SpawnActor<ALLLamp>(); L->Setup(r * R::Slots + i);
			L->Place(LampSpot(r, i), Yaw(r, R::Spot(i)));
			Lamps.Add(L);
		}
	Cart = GetWorld()->SpawnActor<ALLCart>(FVector(430, 200, 0), FRotator::ZeroRotator); Cart->Setup();
	UMaterialInterface* Wood = LLWorld::Flat({.14f, .085f, .05f});
	for (int32 i = 0; i < R::Slots; ++i)
		Placed.Add(LLWorld::Shape(GetWorld(), TEXT("Cylinder"), Pile() + FVector(0, (i % 6) * 14 - 35, 8 + i / 6 * 13), {13, 13, 262}, Wood, FRotator(90, 0, 0), false));
	if (USoundBase* W = LLWorld::Sound(TEXT("water")))
		if (UAudioComponent* A = UGameplayStatics::SpawnSoundAtLocation(this, W, Dock() + FVector(0, 600, 0), FRotator::ZeroRotator, .7f, 1, 0, LLWorld::Falloff(1500, 9000))) A->bAutoDestroy = false;
	Raid.OnLog = [this](const FString& K, const FString& D) { Rules.Log(K, D); };
	Rules.Seed = Seed;
	FString Policy;
	const bool bWantLoad = UGameplayStatics::HasOption(OptionsString, TEXT("load")) || FParse::Param(FCommandLine::Get(), TEXT("G4Load"));
	if (!(bLoaded = bWantLoad && Load()))
	{
		R::Remove();
		Rules.Log(TEXT("start"), FString::FromInt(Seed));
		StartMorning({});
	}
	if (FParse::Value(FCommandLine::Get(), TEXT("G4Bot="), Policy))
	{
		Cast<ALLController>(Player->GetController())->bBot = true;
		GetWorld()->SpawnActor<ALLRingBot>()->Policy = Policy;
	}
}

void ALLRingGame::SaveJournal()
{
	if (!JournalFile.IsEmpty()) FFileHelper::SaveStringArrayToFile(Rules.Journal, *JournalFile, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
}

bool ALLRingGame::Load()
{
	FString Err;
	FLLRing S;
	if (!R::Read(S, Err)) { UE_LOG(LogTemp, Warning, TEXT("G4 load failed: %s"), *Err); return false; }
	Rules = S;
	bDeerDone = Rules.Road[R::E].bMet; bFerryDone = Rules.Road[R::S].bMet; bGuided = Rules.Road[R::W].bMet;
	Rules.Log(TEXT("load"), FString::Printf(TEXT("day%d"), Rules.Day));
	UE_LOG(LogTemp, Display, TEXT("G4 load day%d order=%s"), Rules.Day, *Rules.OrderText());
	StartMorning({});
	return true;
}

// ---------- 말 ----------

bool ALLRingGame::Holds(const FString& If, bool bFirst) const
{
	if (If.IsEmpty()) return true;
	TArray<FString> Terms;
	If.ParseIntoArray(Terms, TEXT(","));
	for (FString T : Terms)
	{
		const bool bNot = T.RemoveFromStart(TEXT("!"));
		FString K, V;
		T.Split(TEXT(":"), &K, &V);
		if (K.IsEmpty()) K = T;
		auto RoadOf = [&V] { for (int32 r = 0; r < R::Roads; ++r) if (V == R::Key(r)) return r; return 0; };
		auto Fate = [&](ELLFate F) { for (const R::FHollow& H : Rules.Hollows) if (H.Who == V) return H.Fate == F || (F == ELLFate::Left && H.Fate == ELLFate::Fell); return false; };
		bool B = false;
		if (K == TEXT("met")) B = Rules.Road[RoadOf()].bMet;
		else if (K == TEXT("joined")) B = Rules.Road[RoadOf()].bJoined;
		else if (K == TEXT("called")) B = Fate(ELLFate::Called);
		else if (K == TEXT("burned")) B = Fate(ELLFate::Burned);
		else if (K == TEXT("left")) B = Fate(ELLFate::Left);
		else if (K == TEXT("home")) B = Rules.IsHome(V);
		else if (K == TEXT("soeun")) B = Rules.Soeun == V;
		else if (K == TEXT("first")) B = bFirst;   // 그 길이 오늘 처음 이어졌다
		if (B == bNot) return false;
	}
	return true;
}

TArray<FLLLine> ALLRingGame::LinesOf(const FString& W) const
{
	TArray<FLLLine> Out;
	auto Add = [&](const FString& Key, bool bFirst = false)
	{
		if (const TArray<FLLLine>* L = Book.Find(Key)) for (const FLLLine& X : *L) if (Holds(X.If, bFirst)) Out.Add(X);
	};
	switch (Phase)
	{
	case EPhase::Morning:
		if (Rules.bRaided && Rules.Day == 4 && Rules.SpiderRoad >= 0)
		{
			const bool bBound = Raid.Spider == ELLSpider::Bound;
			if (W == TEXT("yeondu")) Add(Raid.IsSafe(TEXT("yeonho")) ? TEXT("raid_yeondu_home") : TEXT("raid_yeondu_away"));
			if (W == TEXT("baru")) Add(bBound ? TEXT("raid_baru_salt") : Raid.Spider == ELLSpider::Fled ? TEXT("raid_baru_fled") : TEXT("raid_baru_none"));
			if (W == TEXT("haeon")) Add(bBound ? TEXT("raid_haeon_bound") : TEXT("raid_haeon_loose"));
			if (W == TEXT("boran") && Raid.BoranHurt()) Add(TEXT("raid_boran_hurt"));
			for (const FLLRaid::FPorter& P : Raid.Porters) if (W == P.Who && P.State == ELLPorter::Safe) Add(TEXT("raid_") + P.Who + (P.bByBoran ? TEXT("_boran") : TEXT("_me")));
		}
		Add(FString::Printf(TEXT("r_d%d_%s"), Rules.Day, *W));
		break;
	case EPhase::Dinner:
		for (int32 r = 0; r < R::Roads; ++r) for (const TCHAR* D : Diners[r]) if (W == D) Add(TEXT("dine_") + W, JoinedOn[r] == Rules.Day);
		break;
	case EPhase::Day: Add(TEXT("z_") + W); break;
	case EPhase::Market: Add(TEXT("market_") + W); break;
	default: break;
	}
	return Out;
}

void ALLRingGame::Tell(const FString& Key, TFunction<void()> Then, bool bFilter)
{
	TArray<FLLLine> L;
	if (const TArray<FLLLine>* X = Book.Find(Key)) for (const FLLLine& Y : *X) if (!bFilter || Holds(Y.If)) L.Add(Y);
	if (!L.Num()) { if (Then) Then(); return; }
	for (int32 i = 0; i < L.Num(); ++i)
	{
		const FLLLine& X = L[i];
		AActor* At = nullptr;
		if (Thing.IsValid() && X.Speaker == Thing->Who) At = Thing.Get();
		else if (X.Speaker == TEXT("boran") && Guard.IsValid()) At = Guard.Get();
		else if (const TWeakObjectPtr<ALLFigure>* P = People.Find(X.Speaker)) At = P->Get();
		for (int32 k = 0; k < Porters.Num() && !At; ++k) if (Porters[k].IsValid() && Porters[k]->Who == X.Speaker) At = Porters[k].Get();
		for (const FString& F : X.Facts) Rules.Hear(F);
		Say(X.Speaker, X.Text, At, i == L.Num() - 1 ? Then : nullptr);
	}
}

void ALLRingGame::Seat(const FString& W, int32 I)
{
	FVector At;
	const bool bRest = Rules.IsHome(W) && !Rules.IsUp(W);
	static const TSet<FString> Known = {TEXT("boran"), TEXT("baru"), TEXT("nuri"), TEXT("haeon"), TEXT("deoksan"), TEXT("yeondu")};
	if (bRest) At = Rest(I);
	else if (Known.Contains(W)) At = LLWorld::SeatOf(W);
	else At = LLRingMap::Seat(I);
	ALLFigure* F = Spawn(W, At, true);
	People.Add(W, F);
	if (bRest) F->Kneel();
}

void ALLRingGame::Arrive(const FString& Title, const FString& Note, const TArray<FString>& Who, TFunction<void()> Then)
{
	Card(Title, Note, 3.5f, [this, Then]
	{
		Stage = ELLStage::Evening; FadeTo = 0; Player->bFrozen = false; bOut = false;
		if (Then) Then();
	});
	Seats = Who; LineAt.Reset(); bAskDeoksan = false;
	for (const auto& P : People) if (P.Value.IsValid()) P.Value->Destroy();
	People.Reset();
	for (auto* A : {&Thing, &Guard, &Guide}) if (A->IsValid()) (*A)->Destroy();
	for (const auto& P : Porters) if (P.IsValid()) P->Destroy();
	for (const auto& P : Voices) if (P.IsValid()) P->Destroy();
	Porters.Reset(); Voices.Reset();
	if (Spider) { Spider->Destroy(); Spider = nullptr; }
	if (Cart) Cart->Puller = nullptr;
	Player->SetLantern(false); Player->SetPost(false); Player->SetCovered(false); Player->Flame = 1;
	Player->SetActorLocation(LLWorld::StartSpot());
	Player->GetController()->SetControlRotation(FRotator(-4, 180, 0));
	int32 Extra = 0, Rests = 0;
	for (const FString& W : Who) Seat(W, Rules.IsHome(W) && !Rules.IsUp(W) ? Rests++ : Extra++);
	Built.Door->SetActorHiddenInGame(false); Built.Door->SetActorEnableCollision(true); Built.Hook->SetActorHiddenInGame(false);
	for (const auto& B : Built.Bowls) B->SetActorHiddenInGame(true);
	for (const auto& S : Ring.Stalls) ShowTree(S.Get(), false);
	ShowLamps(true);
}

void ALLRingGame::ShowLamps(bool bInstant)
{
	for (int32 r = 0; r < R::Roads; ++r)
		for (int32 i = 0; i < R::Slots; ++i)
			if (ALLLamp* L = LampAt(r, i)) { if (Rules.Road[r].State[i] == ELLLamp::Hole) L->Place(LampSpot(r, i), Yaw(r, R::Spot(i))); L->Show(Rules.Road[r].State[i], bInstant); }
	for (int32 i = 0; i < Placed.Num() && i < R::Slots; ++i) if (Placed[i]) Placed[i]->SetActorHiddenInGame(i >= Rules.Stock);
	if (Cart) Cart->ShowPosts(Rules.Cart);
}

// ---------- 하루 ----------

void ALLRingGame::StartMorning(const TArray<int32>& Fell)
{
	Hush();
	Phase = EPhase::Morning;
	TArray<FString> Who;
	for (const TCHAR* W : Regulars) Who.Add(W);
	for (const TCHAR* W : Returnees) if (Rules.IsHome(W)) Who.Add(W);
	FString Note = Rules.Day == 1 ? TEXT("첫날. 바루가 깎은 기둥 열 개가 마당에 있다. 길은 넷이다.") : FString::Printf(TEXT("기름 %d병, 기둥 %d개."), Rules.Oil, Rules.Stock);
	for (int32 r : Fell) Note += TEXT("\n밤사이 ") + R::Ko(r) + TEXT(" 길 끝 기둥이 쓰러졌다.");
	if (Rules.Day == 7) Note = TEXT("장날 아침이다.");
	const bool bRaid = Rules.Day == 4 && !Rules.bRaided;
	// 밤새 짐꾼들이 수레를 문 앞으로 끌어다 놓는다
	if (Cart) { Cart->Puller = nullptr; Cart->SetActorLocationAndRotation(FVector(430, 200, 0), FRotator::ZeroRotator); }
	Arrive(FString(DayName[FMath::Clamp(Rules.Day, 1, 7)]) + TEXT(" 아침"), Note, Who, [this, bRaid]
	{
		if (Rules.Day == 1) Tell(TEXT("r_start"));
		if (bRaid)
		{
			int32 Best = -1;
			for (int32 r = 0; r < R::Roads; ++r) if (Rules.Built(r) > 0 && (Best < 0 || Rules.Count(r, ELLLamp::Lit) * 100 + Rules.Built(r) > Rules.Count(Best, ELLLamp::Lit) * 100 + Rules.Built(Best))) Best = r;
			if (Best < 0) { Rules.bRaided = true; Rules.Log(TEXT("raid_skip")); return; }
			Rules.SpiderRoad = Best;
			Tell(FString(TEXT("m4_boran_")) + R::Key(Best));
			Tell(TEXT("m4_boran"));
		}
		if (Rules.Day == 7) { Tell(TEXT("m7_boran")); if (Rules.Soeun == TEXT("alone")) Tell(TEXT("m7_alone")); }
	});
	Rules.Log(TEXT("morning_tavern"), FString::FromInt(Rules.Day));
	SaveJournal();
}

void ALLRingGame::StartDay()
{
	Phase = EPhase::Day; Stage = ELLStage::Road; bOut = false; bDuskWarned = false;
	DayLeft = DayLen;
	Player->SetLantern(true); Player->SetCovered(false);
	Built.Hook->SetActorHiddenInGame(true); Built.Door->SetActorHiddenInGame(true); Built.Door->SetActorEnableCollision(false);
	for (const auto& P : People) if (P.Value.IsValid()) P.Value->Destroy();
	People.Reset(); LineAt.Reset();
	SpawnZonePeople();
	if (Rules.Road[R::E].bMet) bDeerDone = true;
	if (!bDeerDone && !Deer.Num()) SpawnDeer();   // 우리에 넣은 사슴은 다음 날에도 우리에 있다
	if (!bGuided) GuideAt = 0;
	Flares.Reset(); Forest = 0; ForestWarn = 0;
	Rules.Log(TEXT("day"), FString::FromInt(Rules.Day));
}

void ALLRingGame::SpawnZonePeople()
{
	for (int32 r = 0; r < R::Roads; ++r)
		for (const TCHAR* W : Zone[r])
		{
			if (!W) continue;
			FVector At = Home(W);
			if (r == R::S && FString(W) == TEXT("mulsae") && !bFerryDone) At = FarDock() + FVector(0, 300, 0);   // 배를 부르기 전에는 건너편에 있다
			if (r == R::W && FString(W) == TEXT("sori") && bGuided) At = Clearing() + FVector(150, 300, 0);
			ALLFigure* F = Spawn(W, At, true);
			People.Add(W, F);
			if (FString(W) == TEXT("sori")) Guide = F;
		}
}

void ALLRingGame::SpawnDeer()
{
	for (const auto& D : Deer) if (D.IsValid()) D->Destroy();
	Deer.Reset();
	FRandomStream Rs(Seed + Rules.Day);
	for (int32 i = 0; i < 5; ++i)
		Deer.Add(MakeDeer(GetWorld(), Pen() + FVector(Rs.FRandRange(-1300, 1300), -PenHalf() - Rs.FRandRange(2300, 3300), 0), i));   // 우리 문 쪽(북쪽) 풀밭에 모여 있다
}

void ALLRingGame::EndDay(bool bFell)
{
	Hush();
	if (Cart) Cart->Puller = nullptr;
	Player->SetPost(false);
	Rules.Log(TEXT("day_end"), bFell ? TEXT("fell") : TEXT("home"));
	StartDusk();
}

void ALLRingGame::StartDusk()
{
	Phase = EPhase::Dusk;
	// 어제 켠 길을 오늘도 켜 두려고 한다. 모자라면 뒤에서부터 끈다
	for (int32 r = R::Roads - 1; r >= 0 && Rules.NightCost() > Rules.Oil; --r) Rules.Road[r].bTonight = false;
	TArray<FString> Who;
	for (const TCHAR* W : Regulars) Who.Add(W);
	Arrive(TEXT("해 질 녘"), FString::Printf(TEXT("기름 %d병. 주점에 %d병이 든다. 어느 길을 켤지 정한다."), Rules.Oil, R::TavernOil), Who, [this] { bNotebook = true; });
}

void ALLRingGame::StartDinner(const TArray<int32>& New)
{
	Phase = EPhase::Dinner;
	for (int32 r : New) JoinedOn[r] = Rules.Day;
	TArray<FString> Who;
	for (const TCHAR* W : Regulars) Who.Add(W);
	for (const TCHAR* W : Returnees) if (Rules.IsHome(W)) Who.Add(W);
	FString Note;
	for (int32 r = 0; r < R::Roads; ++r)
		if (Rules.IsOpen(r)) { for (const TCHAR* D : Diners[r]) Who.AddUnique(D); Note += (Note.IsEmpty() ? TEXT("오늘 밤 이어진 길: ") : TEXT(", ")) + R::Ko(r); }
	if (Note.IsEmpty()) Note = TEXT("오늘 밤 이어진 길은 없다.");
	for (int32 r : New) Note += TEXT("\n") + R::Ko(r) + TEXT(" 사람들이 처음으로 저녁을 먹으러 왔다.");
	NightKind = Rules.Tonight();
	Arrive(FString(DayName[FMath::Clamp(Rules.Day, 1, 7)]) + TEXT(" 저녁"), Note, Who, nullptr);
	ShowLamps(false);
	SaveJournal();
}

void ALLRingGame::StartNight()
{
	Phase = EPhase::Night;
	Rules.Log(TEXT("night"), FString::FromInt(int32(NightKind)));
	switch (NightKind)
	{
	case R::ENight::Knock:
		Stage = ELLStage::Home;
		Say(FString(), TEXT("(밤늦게 문을 두드리는 소리. 세 번.)"), nullptr, nullptr, TEXT("knock3"));
		Say(FString(), TEXT("(조금 늦게, 한 번 더.)"), nullptr, nullptr, TEXT("knock1"));
		Tell(TEXT("r_knock"), [this] { NextMorning(); });
		return;
	case R::ENight::Alone:
		Stage = ELLStage::Home;
		Rules.Alone();
		if (People.Contains(TEXT("nuri"))) People[TEXT("nuri")]->WalkTo(FVector(300, 0, 0), 200);
		Tell(TEXT("r_alone"), [this] { NextMorning(); });
		return;
	case R::ENight::Hollow0: case R::ENight::Hollow1: case R::ENight::Soeun: break;
	default:
		Card(TEXT("밤"), TEXT("아무 일도 없었다. 꺼진 길에서 바람 소리만 났다."), 2.5f, [this] { NextMorning(); });
		return;
	}
	Stage = ELLStage::Road; bOut = false; Stiff = 0; WalkWait = 0;
	OilFull = OilLeft = NightKind == R::ENight::Soeun ? 600 : 420; Oil = 1; WarnStep = 0; DarkFor = 0;
	Player->SetLantern(true);
	Built.Hook->SetActorHiddenInGame(true); Built.Door->SetActorHiddenInGame(true); Built.Door->SetActorEnableCollision(false);
	if (R::FHollow* H = Hollow())
	{
		const int32 Road = H->Road;
		const float Edge = Rules.Road[Road].bTonight ? Rules.Count(Road, ELLLamp::Lit) * R::Gap : 0;
		Thing = Spawn(H->Who, LLRingMap::Road(Road, FMath::Clamp(Edge + 3500, 26000.f, 84000.f)), false);
		Thing->SetActorScale3D(FVector(H->Who == TEXT("galmae") ? 1.05f : 1.2f));
		if (H->Who == TEXT("yeoul")) Thing->Dress();
		Say(FString(), FString::Printf(TEXT("(%s 길 쪽에서 무언가 걸어오는 소리가 났다는 말이 돈다.)"), *R::Ko(Road)), nullptr);
	}
	else
	{
		Rules.StartVoices(Seed);
		Say(FString(), TEXT("(종마루 쪽에서 종이 한 번 울렸다. 계단 위에서 누가 내려온다.)"), nullptr, nullptr, TEXT("toll"));
	}
	Rules.Log(TEXT("out"), TEXT("night"));
}

void ALLRingGame::EndNight(bool bFell)
{
	Hush();
	R::FHollow* H = Hollow();
	if (H && H->Fate == ELLFate::None) Rules.Leave(*H, bFell);
	if (H && H->Fate == ELLFate::Called && Thing.IsValid() && !bFell)
	{
		Stage = ELLStage::Home;
		Thing->WalkTo(Rest(0) + FVector(200, 0, 0), 170);
		Tell(H->Who == TEXT("yeoul") ? TEXT("home_called") : TEXT("r_h1_home"), [this] { NextMorning(); });
		return;
	}
	if (NightKind == R::ENight::Soeun && Rules.Soeun == TEXT("home") && !bFell)
	{
		Stage = ELLStage::Home;
		for (const auto& V : Voices) if (V.IsValid()) { V->WalkTo(Rest(1) + FVector(200, 0, 0), 190); People.Add(TEXT("soeun"), V); }
		Voices.Reset();
		for (const FLLLine& L : Story.Home[TEXT("soeun")]) if (const TWeakObjectPtr<ALLFigure>* At = People.Find(L.Speaker)) Say(L.Speaker, L.Text, At->Get());
		Say(FString(), TEXT("국그릇이 하나 더 놓였다."), nullptr, [this] { NextMorning(); });
		return;
	}
	NextMorning();
}

void ALLRingGame::NextMorning()
{
	Hush();
	SaveJournal();
	if (Rules.Tonight() == R::ENight::End) { Finish(); return; }
	const TArray<int32> Fell = Rules.Morning();
	const bool bOk = Rules.Write();
	Rules.Log(TEXT("save"), FString::Printf(TEXT("day%d %s"), Rules.Day, bOk ? TEXT("ok") : TEXT("fail")));
	StartMorning(Fell);
}

// ---------- 장날 ----------

void ALLRingGame::StartMarket()
{
	Phase = EPhase::Market; Stage = ELLStage::Road; bOut = false;
	Player->SetLantern(true);
	Built.Hook->SetActorHiddenInGame(true); Built.Door->SetActorHiddenInGame(true); Built.Door->SetActorEnableCollision(false);
	for (const auto& P : People) if (P.Value.IsValid()) P.Value->Destroy();
	People.Reset(); LineAt.Reset();
	FString Open;
	for (int32 r = 0; r < R::Roads; ++r)
	{
		if (!Rules.Opens(r)) continue;
		Open += R::Key(r);
		ShowTree(Ring.Stalls[r].Get(), true);
		int32 k = 0;
		for (const TCHAR* W : Sellers[r])
		{
			if (!W) continue;
			People.Add(W, Spawn(W, Stall(r) + FRotator(0, Yaw(r, 2700), 0).RotateVector(FVector(k * 110 - 150, -320, 0)), true));
			++k;
		}
	}
	const TCHAR* Ours[] = {TEXT("baru"), TEXT("haeon"), TEXT("yeondu")};
	for (int32 i = 0; i < 3; ++i) People.Add(Ours[i], Spawn(Ours[i], Cross + FVector(-900 + i * 260, -600, 0), true));
	Rules.Log(TEXT("market"), Open.IsEmpty() ? TEXT("-") : Open);
	if (Open.IsEmpty()) Tell(TEXT("market_none"));
}

void ALLRingGame::Finish()
{
	Phase = EPhase::Over; Stage = ELLStage::Home;
	Hush();
	TArray<FString> Who;
	for (const TCHAR* W : Regulars) Who.Add(W);
	for (const TCHAR* W : Returnees) if (Rules.IsHome(W)) Who.Add(W);
	for (const auto& P : People) if (P.Value.IsValid()) P.Value->Destroy();
	People.Reset();
	int32 Extra = 0, Rests = 0;
	for (const FString& W : Who) Seat(W, Rules.IsHome(W) && !Rules.IsUp(W) ? Rests++ : Extra++);
	Player->SetActorLocation(LLWorld::StartSpot());
	Player->GetController()->SetControlRotation(FRotator(-4, 180, 0));
	TArray<FString> Keys = {TEXT("r_d7_boran"), TEXT("r_d7_baru"), TEXT("r_d7_nuri")};
	TFunction<void()> Last = [this] { ShowSummary(); };
	for (int32 i = Keys.Num() - 1; i >= 0; --i) { const FString K = Keys[i]; TFunction<void()> Next = Last; Last = [this, K, Next] { Tell(K, Next); }; }
	Last();
}

void ALLRingGame::ShowSummary()
{
	FString T = TEXT("등을 세운 순서: ") + Rules.OrderText();
	for (int32 r = 0; r < R::Roads; ++r)
	{
		const R::FRoad& X = Rules.Road[r];
		T += FString::Printf(TEXT("\n%s   기둥 %d / %d"), *R::Ko(r), Rules.Built(r), R::Slots);
		if (X.bJoined) T += TEXT("   이어졌다");
		else if (X.bMet) T += TEXT("   사람을 만났다");
	}
	T += FString::Printf(TEXT("\n\n남은 기름 %d병"), Rules.Oil);
	for (const R::FHollow& H : Rules.Hollows)
	{
		const FString N = Story.NameOf(H.Who);
		switch (H.Fate)
		{
		case ELLFate::Burned: T += TEXT("\n") + N + TEXT("은 이제 부를 수 없다."); break;
		case ELLFate::Called: T += TEXT("\n") + N + TEXT("이 주점에서 잔다."); break;
		default: T += TEXT("\n") + N + TEXT("은 아직 어둠 속에 있다."); break;
		}
	}
	if (Rules.bRaided && Rules.SpiderRoad >= 0)
		T += TEXT("\n수레거미: ") + (Rules.Spider == ELLSpider::Bound ? FString(TEXT("묶였다")) : Rules.Spider == ELLSpider::Fled ? FString(TEXT("달아났다")) : TEXT("아직 ") + R::Ko(Rules.SpiderRoad) + TEXT(" 길에 앉아 있다"));
	T += Rules.Soeun == TEXT("home") ? TEXT("\n소은이 다시 편지를 나른다.") : Rules.Soeun == TEXT("alone") ? TEXT("\n누리가 소은의 목도리만 들고 왔다.") : TEXT("\n종마루 계단에서 아직 소은의 목소리가 난다.");
	Card(TEXT("첫 고리"), T, 1e9f, nullptr);
	bWantAsk = true;
	Stage = ELLStage::End;
	Rules.Log(TEXT("end"), Rules.OrderText());
	R::Remove();
	SaveJournal();
}

// ---------- 글 ----------

FIntPoint ALLRingGame::Site() const
{
	for (int32 r = 0; r < R::Roads; ++r)
	{
		const int32 I = Rules.Next(r);
		if (I < R::Slots && NearTo(StandSpot(r, I), 330)) return FIntPoint(r, I);
	}
	return FIntPoint(-1, -1);
}

FString ALLRingGame::Prompt() const
{
	if (bQuitAsk) return Super::Prompt();
	if (Stage == ELLStage::End) return bWantAsk ? TEXT("1 다음 고리도 하고 싶다     2 여기까지 한다") : TEXT("E 처음 화면으로");
	if (Stage == ELLStage::Dark) return Super::Prompt();
	if (Stage == ELLStage::Card || bAskDeoksan || Stage == ELLStage::Home) return FString();
	const FString W = FocusPerson();
	if (!W.IsEmpty() && (Stage == ELLStage::Evening || Phase == EPhase::Day || Phase == EPhase::Market))
	{
		if (IsTalking()) return TEXT("E 넘기기");
		return LineAt.FindRef(W) < LinesOf(W).Num() ? TEXT("E ") + Story.NameOf(W) + TEXT(" 이야기를 듣는다") : FString();
	}
	if (Stage == ELLStage::Evening)
	{
		if (Phase == EPhase::Dusk || !Near(LLWorld::HookSpot(), 260) || IsTalking()) return FString();
		if (Phase == EPhase::Morning) return Rules.Day == 4 && !Rules.bRaided ? TEXT("E 등과 갈고리를 들고 나간다") : Rules.Day == 7 ? TEXT("E 장터로 나간다") : TEXT("E 등을 들고 나간다 (낮이 시작된다)");
		if (Phase == EPhase::Dinner)
			return NightKind == R::ENight::Hollow0 || NightKind == R::ENight::Hollow1 ? TEXT("E 등을 들고 나간다 (저녁은 끝난다)") : NightKind == R::ENight::Soeun ? TEXT("E 등을 들고 종마루로 간다") : TEXT("E 잠자리에 든다");
		return FString();
	}
	if (Phase == EPhase::Day)
	{
		if (!IsOutside()) return Near(LLWorld::HookSpot(), 260) && !IsTalking() ? TEXT("E 낮을 마친다 (해 질 녘으로)") : FString();
		const FIntPoint S = Site();
		const bool bAtCart = NearTo(Cart->GetActorLocation(), 260);
		if (Cart->Puller.IsValid()) return TEXT("E 수레를 놓는다");
		if (S.X >= 0 && Rules.Road[S.X].State[S.Y] == ELLLamp::Post) return LampAt(S.X, S.Y)->IsUp() ? TEXT("E 불을 붙인다") : FString();
		if (Rules.bShoulder)
		{
			if (S.X >= 0) return Rules.NeedsPlay(S.X, S.Y) && !PlayOk(S.X) ? (S.X == R::N ? TEXT("(땅이 미끄러진다. 종이 울릴 때 세운다)") : TEXT("(여기는 구역 사람들이 허락해야 세운다)")) : TEXT("E 기둥을 세운다");
			return bAtCart ? TEXT("E 기둥을 도로 싣는다") : FString();
		}
		if (NearTo(Pile(), 330) && Rules.Stock > 0 && Rules.Cart < R::CartMax && FVector::Dist2D(Cart->GetActorLocation(), Pile()) < 900) return TEXT("E 기둥을 싣는다 (여덟 개까지)");
		if (bAtCart)
		{
			// 수레가 등 자리 가까이 있으면 기둥을 멘다. 아니면 끈다
			bool bSiteNear = false;
			for (int32 r = 0; r < R::Roads; ++r) if (Rules.Next(r) < R::Slots && FVector::Dist2D(Cart->GetActorLocation(), StandSpot(r, Rules.Next(r))) < 900) bSiteNear = true;
			return Rules.Cart > 0 && bSiteNear ? TEXT("E 기둥을 멘다") : TEXT("E 수레를 끈다");
		}
		if (NearTo(Dock(), 520) && !bFerryDone) return TEXT("F 등을 든다 (나루 신호)");
		if (InForest(Player->GetActorLocation()) && !Rules.Road[R::W].bMet) return Player->bCovered ? TEXT("R 갓을 벗긴다") : TEXT("R 등을 가린다");
		return FString();
	}
	if (Phase == EPhase::Raid)
	{
		if (CanHook()) return TEXT("E 갈고리를 바퀴에 건다");
		if (PorterHere() >= 0) return TEXT("E 소리 나는 쪽을 부른다");
		if (Spider && Raid.Spider == ELLSpider::Loose && NearTo(Spider->GetActorLocation(), 1300) && Stun <= 0) return TEXT("F 등을 높이 든다");
		return FString();
	}
	if (Phase == EPhase::Night)
	{
		if (const R::FHollow* H = const_cast<ALLRingGame*>(this)->Hollow(); H && Thing.IsValid())
		{
			if (CanStrip()) return TEXT("E 걸친 것을 떼어 낸다");
			if (H->Fate == ELLFate::None && Rules.IsWeak(*H) && NearTo(Thing->GetActorLocation(), 420) && !IsTalking())
				return Rules.HasAnswered(*H) ? TEXT("E 손을 잡는다") : Rules.CallsLeft(*H).Num() ? TEXT("숫자로 부른다     F 불을 붙인다     (두고 돌아가도 된다)") : TEXT("F 불을 붙인다     (두고 돌아가도 된다)");
			if (H->Fate == ELLFate::None && NearTo(Thing->GetActorLocation(), 1400)) return TEXT("F 등을 높이 든다");
		}
		if (NightKind == R::ENight::Soeun && Voices.Num() && Rules.Soeun == TEXT("dark"))
		{
			const int32 V = AimedVoice();
			if (V >= 0 && FVector::Dist2D(Voices[V]->GetActorLocation(), Player->GetActorLocation()) < HandReach) return TEXT("E 손을 내민다     F 등을 높이 든다");
			if (V >= 0) return TEXT("숫자로 묻는다     F 등을 높이 든다");
		}
	}
	return FString();
}

FString ALLRingGame::Caption() const
{
	if (IsTalking()) return Super::Caption();
	if (Phase == EPhase::Raid && RingShow > 0 && Porters.IsValidIndex(LastRing) && Porters[LastRing].IsValid())
		return TEXT("(") + Direction(Porters[LastRing].Get()) + (LastRing == 0 ? TEXT(", 방울이 두 번씩 울린다)") : TEXT(", 방울이 한 번씩 울린다)"));
	if (Phase == EPhase::Day && Player.IsValid())
	{
		const FVector P = Player->GetActorLocation();
		if (FVector::Dist2D(P, Gate(R::N)) < 9000) return BellRings() ? TEXT("(종이 울린다. 땅이 멈췄다.)") : TEXT("(종이 멎었다. 발밑 땅이 옆으로 흐른다.)");
		if (BirdShow > 0) return TEXT("(검은 새들이 등불 쪽으로 모여든다.)");
		if (Guide.IsValid() && Whistle > 2.2f && NearTo(Guide->GetActorLocation(), 4000) && GuideAt > 0 && !bGuided) return TEXT("(") + Direction(Guide.Get()) + TEXT(", 휘파람)");
	}
	if (Phase == EPhase::Night && NightKind == R::ENight::Soeun)
		for (const auto& F : Voices) if (F.IsValid() && F->bMoving && F->bSteps) return TEXT("(") + Direction(F.Get()) + TEXT(", 자갈 밟는 소리)");
	return FString();
}

TArray<FString> ALLRingGame::SoeunCalls() const { return Rules.SoeunCalls(Public); }

FString ALLRingGame::Notebook() const
{
	if (!bNotebook || bAskDeoksan || Stage == ELLStage::Card || Stage == ELLStage::End) return FString();
	if (Phase == EPhase::Raid && Raid.Stopped > 0 && Raid.Spider == ELLSpider::Loose) return FString::Printf(TEXT("멈춘 바퀴   %d / %d"), Raid.Stopped, FLLRaid::Wheels);
	if (Phase == EPhase::Night)
	{
		if (const R::FHollow* H = const_cast<ALLRingGame*>(this)->Hollow())
		{
			const bool bWeak = Rules.IsWeak(*H);
			TArray<FString> C = bWeak ? Rules.CallsLeft(*H) : TArray<FString>();
			if (!bWeak) for (const FString& F : H->Facts) if (Rules.Known.Contains(F)) C.Add(F);
			if (!C.Num()) return Story.NameOf(H->Who) + TEXT(" 이야기\n\n들은 것이 없다.");
			FString Out = Story.NameOf(H->Who) + (bWeak ? TEXT("에게 던질 말\n") : TEXT(" 이야기\n"));
			for (int32 i = 0; i < C.Num(); ++i) Out += bWeak ? FString::Printf(TEXT("\n%d   %s"), i + 1, *Story.Facts[C[i]].Topic) : TEXT("\n") + Story.Facts[C[i]].Topic;
			return Out;
		}
		if (NightKind == R::ENight::Soeun)
		{
			const TArray<FString> C = SoeunCalls();
			FString Out = TEXT("소은에게 물을 말\n");
			for (int32 i = 0; i < C.Num(); ++i) Out += FString::Printf(TEXT("\n%d   %s%s"), i + 1, *Story.Facts[C[i]].Topic, Public.Contains(C[i]) ? TEXT("  (벽보)") : TEXT(""));
			return Out;
		}
		return FString();
	}
	if (Phase == EPhase::Day || Phase == EPhase::Morning || Phase == EPhase::Dinner)
	{
		FString Out = FString::Printf(TEXT("%s   기름 %d병   기둥 마당 %d · 수레 %d"), DayName[FMath::Clamp(Rules.Day, 1, 7)], Rules.Oil, Rules.Stock, Rules.Cart + Rules.bShoulder);
		if (Phase == EPhase::Day) Out += FString::Printf(TEXT("\n해 지기까지 %d분 %02d초"), int32(DayLeft) / 60, int32(DayLeft) % 60);
		for (int32 r = 0; r < R::Roads; ++r)
			Out += FString::Printf(TEXT("\n%s   %d / %d%s"), *R::Ko(r), Rules.Built(r), R::Slots, Rules.Road[r].bJoined ? TEXT("   이어짐") : Rules.Road[r].bMet ? TEXT("   만남") : TEXT(""));
		if (!bDeerDone && Deer.Num() && Rules.Built(R::E) >= R::Gate(R::E) - 2)
		{
			int32 In = 0;
			for (const auto& D : Deer) In += D.IsValid() && InPen(D->GetActorLocation());
			Out += FString::Printf(TEXT("\n사슴   %d / %d 우리에"), In, Deer.Num());
		}
		FString Clues;
		for (const FString& F : Rules.Known) if (F.StartsWith(TEXT("clue_"))) Clues += TEXT("\n") + Story.Facts[F].Topic;
		if (!Clues.IsEmpty()) Out += TEXT("\n") + Clues;
		return Out;
	}
	return FString();
}

FString ALLRingGame::Choices() const
{
	if (IsTalking()) return FString();
	if (bAskDeoksan) return TEXT("덕산이 대답을 기다린다\n\n1   태웠다고 말한다\n2   못 봤다고 한다\n3   아무 말도 하지 않는다");
	if (Phase == EPhase::Dusk && Stage == ELLStage::Evening)
	{
		FString Out = FString::Printf(TEXT("오늘 밤 켤 길\n기름 %d병 가운데 %d병을 쓴다 (주점 %d병)\n"), Rules.Oil, Rules.NightCost(), R::TavernOil);
		for (int32 r = 0; r < R::Roads; ++r)
		{
			const int32 C = Rules.Cost(r);
			const R::FRoad& X = Rules.Road[r];
			FString Note = C == 0 ? TEXT("기둥 없음") : FString::Printf(TEXT("등 %d · %d병"), Rules.Built(r), C);
			if (C && Rules.IsComplete(r) && X.bMet && !X.bJoined) Note += TEXT(" · 켜면 이어진다");
			else if (C && Rules.IsComplete(r) && !X.bMet) Note += TEXT(" · 사람을 아직 못 만났다");
			Out += FString::Printf(TEXT("\n%d   %s   %s   %s"), r + 1, X.bTonight ? TEXT("[켬]") : TEXT("[끔]"), *R::Ko(r), *Note);
		}
		Out += TEXT("\n\n5   이대로 켠다\n     끈 길은 밤사이 끝에서부터 쓰러진다");
		return Out;
	}
	if (Phase == EPhase::Raid && Stage == ELLStage::Road && Guard.IsValid())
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
	return FString();
}

// ---------- 조작 ----------

void ALLRingGame::Use()
{
	if (bQuitAsk) return;
	if (Stage == ELLStage::End) { if (!bWantAsk) UGameplayStatics::OpenLevel(this, TEXT("L_Road"), true, TEXT("game=/Script/LastLight.LLGameMode")); return; }
	if (Stage == ELLStage::Dark) { Super::Use(); return; }
	const FString P = Prompt();
	if (P.IsEmpty() || Stage == ELLStage::Card) return;

	const FString W = FocusPerson();
	if (!W.IsEmpty() && (Stage == ELLStage::Evening || Phase == EPhase::Day || Phase == EPhase::Market))
	{
		if (IsTalking())
		{
			if (Queue[0].Age > .4f) { if (Talking.IsValid()) Talking->Stop(); Queue[0].Age = Queue[0].Dur; }
			return;
		}
		const TArray<FLLLine> L = LinesOf(W);
		int32& I = LineAt.FindOrAdd(W);
		if (!L.IsValidIndex(I)) return;
		const FLLLine Line = L[I++];
		const bool bLast = I == L.Num();
		for (const FString& F : Line.Facts) Rules.Hear(F);
		Rules.Log(TEXT("hear"), W);
		const bool bQuestion = Phase == EPhase::Morning && Rules.Day == 3 && W == TEXT("deoksan") && Line.Text.Contains(TEXT("못 봤습니까"));
		Say(W, Line.Text, People[W].Get(), [this, bQuestion] { if (bQuestion) bAskDeoksan = true; });
		if (bLast && Phase == EPhase::Day)
		{
			// 구역의 첫 사람과 이야기를 마치면 그 구역 사람을 만난 것이다. 말이 끊겨도 들은 것은 들은 것이다
			for (int32 r = 0; r < R::Roads; ++r)
			{
				if (W != Zone[r][0] || Rules.Road[r].bMet) continue;
				if ((r == R::E && !bDeerDone) || (r == R::S && !bFerryDone)) continue;
				Rules.Meet(r);
				LineAt.Remove(W);
			}
		}
		// 솔이는 첫마디부터 앞장설 채비를 한다
		if (W == TEXT("sori") && Phase == EPhase::Day && !Rules.Road[R::W].bMet && !bGuided && Guide.IsValid() && GuideAt == 0) { GuideAt = 1; Whistle = 0; Rules.Log(TEXT("guide"), TEXT("start")); }
		return;
	}
	if (Stage == ELLStage::Evening)
	{
		if (Phase == EPhase::Morning) { if (Rules.Day == 4 && !Rules.bRaided) StartRaid(); else if (Rules.Day == 7) StartMarket(); else StartDay(); }
		else if (Phase == EPhase::Dinner) StartNight();
		return;
	}

	if (Phase == EPhase::Day)
	{
		if (!IsOutside()) { if (P.StartsWith(TEXT("E 낮을"))) EndDay(false); return; }
		if (Cart->Puller.IsValid()) { Cart->Puller = nullptr; return; }
		const FIntPoint S = Site();
		if (S.X >= 0)
		{
			ALLLamp* L = LampAt(S.X, S.Y);
			if (Rules.Road[S.X].State[S.Y] == ELLLamp::Post)
			{
				if (!L->IsUp() || !Rules.Light(S.X)) return;
				L->Show(ELLLamp::Lit);
				UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")), .45f, 1.2f);
				return;
			}
			if (Rules.bShoulder && Rules.Plant(S.X, PlayOk(S.X)))
			{
				Player->SetPost(false);
				L->Place(LampSpot(S.X, S.Y), Yaw(S.X, R::Spot(S.Y)));
				L->Show(ELLLamp::Post);
				UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("hammer")), L->GetActorLocation(), .6f);
				return;
			}
		}
		if (Rules.bShoulder) { if (P == TEXT("E 기둥을 도로 싣는다") && Rules.PutBack()) { Player->SetPost(false); Cart->ShowPosts(Rules.Cart); } return; }
		if (P.StartsWith(TEXT("E 기둥을 싣는다")) && Rules.Load())
		{
			UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("hammer")), Pile(), .6f, .8f);
			ShowLamps(true);
			return;
		}
		if (P == TEXT("E 기둥을 멘다")) { if (Rules.Take()) { Player->SetPost(true); Cart->ShowPosts(Rules.Cart); } return; }
		if (P == TEXT("E 수레를 끈다")) Cart->Puller = Player.Get();
		return;
	}
	if (Phase == EPhase::Raid)
	{
		if (CanHook() && Raid.Hook())
		{
			Spider->StopWheel(Raid.Stopped - 1);
			Spider->Buck(Player->GetActorLocation());
			UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("hammer")), Spider->GetActorLocation(), .9f, .7f);
			Spider->Speed = 380 * (1 - .07f * Raid.Stopped);
			ChargeWait = FMath::Max(ChargeWait, 3.5f);
			if (Raid.Spider == ELLSpider::Bound)
			{
				Spider->Bind();
				Hush();
				Say(FString(), TEXT("(거미가 다리를 접고 주저앉는다. 바퀴 여덟 개가 다 멈췄다.)"), nullptr);
				if (Guard.IsValid() && NearTo(Guard->GetActorLocation(), 2500)) Tell(TEXT("raid_bound"));
			}
			else if (Raid.Stopped == FLLRaid::BellsAt) StartBells();
			else Say(FString(), TEXT("(바퀴 하나가 멈췄다. 거미가 몸을 털며 물러난다.)"), nullptr);
			return;
		}
		const int32 Who = PorterHere();
		if (Who >= 0 && Raid.Reach(Who, false))
		{
			RingLeft[Who] = 1e9f;
			Hush();
			Say(TEXT("나"), TEXT("거기 누구 있어요? 주점에서 왔어요."), nullptr);
			Tell(TEXT("raid_found_") + Porters[Who]->Who, [this, Who]
			{
				if (!Porters.IsValidIndex(Who) || !Porters[Who].IsValid()) return;
				Porters[Who]->Rise(); Porters[Who]->Pace = 230; Porters[Who]->Follow(Player.Get());
			});
		}
		return;
	}
	if (Phase != EPhase::Night) return;
	if (R::FHollow* H = Hollow())
	{
		if (CanStrip() && Rules.Strip(*H))
		{
			const int32 I = H->Stripped;
			if (H->Who == TEXT("yeoul")) Thing->DropItem(I - 1);
			UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(I == 3 ? TEXT("bowl") : TEXT("gone")), Thing->GetActorLocation(), .8f);
			Stiff = 0;
			Hush(); Tell(H->Who == TEXT("yeoul") ? FString::Printf(TEXT("strip%d"), I) : FString::Printf(TEXT("r_h1_strip%d"), I), nullptr, false);
			if (Rules.IsWeak(*H)) { bNotebook = true; Thing->Kneel(); if (!Rules.CallsLeft(*H).Num()) Tell(H->Who == TEXT("yeoul") ? TEXT("nocall") : TEXT("r_h1_none"), nullptr, false); return; }
			const FVector Me = Player->GetActorLocation();
			WalkWait = 1.5f;
			Thing->WalkTo(Me + (Thing->GetActorLocation() - Me).GetSafeNormal2D() * 950, 520);
			return;
		}
		if (P == TEXT("E 손을 잡는다") && Rules.Bring(*H))
		{
			const FVector At = Thing->GetActorLocation();
			const FString Who = H->Who;
			Thing->Destroy();
			Thing = Spawn(Who, At, true);
			Thing->Follow(Player.Get());
			Tell(Who == TEXT("yeoul") ? TEXT("bring") : TEXT("r_h1_bring"), nullptr, false);
		}
		return;
	}
	if (NightKind == R::ENight::Soeun && P.StartsWith(TEXT("E 손을")))
	{
		const int32 V = AimedVoice();
		if (V < 0) return;
		const FLLRoad& Rd = Story.Road[TEXT("soeun")];
		const bool bReal = Rules.Hand(V);
		Hush();
		if (!bReal)
		{
			Player->bFrozen = true;
			Say(TEXT("soeun"), Rd.TakenFake, Voices[V].Get(), [this] { OnRescued = [this] { EndNight(true); }; Blackout(); }, FString(), true);
			return;
		}
		Voices[V]->Follow(Player.Get());
		for (const FString& T : Rd.Taken) Say(TEXT("soeun"), T, Voices[V].Get());
		for (int32 i = 0; i < Voices.Num(); ++i)
		{
			if (i == V || !Voices[i].IsValid()) continue;
			TWeakObjectPtr<ALLFigure> Other = Voices[i];
			Say(TEXT("soeun"), Rd.Left, Other.Get(), [this, Other] { if (Other.IsValid()) { UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("gone")), Other->GetActorLocation(), 1, 1, 0, LLWorld::Falloff(500, 4000)); Other->Destroy(); } }, FString(), true);
		}
		Voices = {Voices[V]};
	}
}

void ALLRingGame::Number(int32 I)
{
	if (bQuitAsk) return;
	if (Stage == ELLStage::End && bWantAsk)
	{
		if (I > 1) return;
		bWantAsk = false;
		Rules.Log(TEXT("want_next"), I == 0 ? TEXT("yes") : TEXT("no"));
		CardText += I == 0 ? TEXT("\n\n둘째 고리는 다음 시제품에서 이어진다.") : TEXT("\n\n여기까지 해 줘서 고맙다.");
		SaveJournal();
		return;
	}
	if (Phase == EPhase::Raid && Stage == ELLStage::Road && Guard.IsValid())
	{
		if (I == 2 && Raid.Recall()) { Guard->Follow(Player.Get()); Say(TEXT("boran"), TEXT("돌아가겠습니다."), Guard.Get()); return; }
		if (I < 2 && Raid.Send(I)) { Guard->WalkTo(BellAt[I] + (Player->GetActorLocation() - BellAt[I]).GetSafeNormal2D() * 120, 330); Tell(TEXT("raid_send")); }
		return;
	}
	if (IsTalking()) return;
	if (bAskDeoksan)
	{
		if (I >= UE_ARRAY_COUNT(Tells)) return;
		bAskDeoksan = false;
		Rules.Log(TEXT("tell"), Tells[I]);
		Tell(FString(TEXT("tell_")) + Tells[I], [this, I] { if (I > 0 && People.Contains(TEXT("deoksan"))) { ALLFigure* D = People[TEXT("deoksan")].Get(); D->LookAt = nullptr; D->WalkTo(FVector(-1090, -230, 0), 110); } }, false);
		return;
	}
	if (Phase == EPhase::Dusk && Stage == ELLStage::Evening)
	{
		if (I < R::Roads) { if (!Rules.Toggle(I)) Say(FString(), Rules.Cost(I) == 0 ? TEXT("(그 길에는 아직 기둥이 없다.)") : TEXT("(기름이 모자란다. 다른 길을 꺼야 한다.)"), nullptr); return; }
		if (I == 4) { const TArray<int32> New = Rules.Dusk(); StartDinner(New); }
		return;
	}
	if (Phase != EPhase::Night) return;
	if (R::FHollow* H = Hollow())
	{
		if (!Thing.IsValid() || !NearTo(Thing->GetActorLocation(), 420)) return;
		const TArray<FString> C = Rules.CallsLeft(*H);
		if (!C.IsValidIndex(I) || !Rules.Call(*H, C[I])) return;
		const FLLFact& F = Story.Facts[C[I]];
		Say(TEXT("나"), F.Call, nullptr);
		Say(H->Who, F.True, Thing.Get(), [this, H]
		{
			if (Rules.HasAnswered(*H)) Tell(TEXT("hand"), nullptr, false);
			else if (!Rules.CallsLeft(*H).Num()) Tell(H->Who == TEXT("yeoul") ? TEXT("nocall") : TEXT("r_h1_none"), nullptr, false);
		});
		return;
	}
	if (NightKind == R::ENight::Soeun && Rules.Soeun == TEXT("dark"))
	{
		const int32 V = AimedVoice();
		const TArray<FString> C = SoeunCalls();
		if (V < 0 || !C.IsValidIndex(I)) return;
		const FString Fact = C[I];
		const FLLFact& F = Story.Facts[Fact];
		Say(TEXT("나"), F.Call, nullptr, [this, V, Fact]
		{
			if (!Voices.IsValidIndex(V) || !Voices[V].IsValid() || Rules.Soeun != TEXT("dark") || !Rules.Voices.IsValidIndex(V)) return;
			const FLLFact& X = Story.Facts[Fact];
			const R::EAnswer A = Rules.Ask(V, Fact, Public.Contains(Fact));
			const FString Text = A == R::EAnswer::True ? X.True : A == R::EAnswer::Again ? X.Again : X.Fake;
			const FString Snd = A == R::EAnswer::True ? X.TrueSound : A == R::EAnswer::Again ? X.AgainSound : X.FakeSound;
			Say(TEXT("soeun"), Text, Voices[V].Get(), [this, V]
			{
				if (!Voices.IsValidIndex(V) || !Voices[V].IsValid()) return;
				const FVector P = Player->GetActorLocation(), D = (Voices[V]->GetActorLocation() - P) * FVector(1, 1, 0);
				Voices[V]->WalkTo(P + D.GetSafeNormal() * FMath::Max(400.f, D.Size() * .65f), 165);
			}, Snd, true);
		}, F.CallSound);
	}
}

int32 ALLRingGame::AimedVoice() const
{
	int32 Best = -1;
	float Dot = -.2f;
	for (int32 i = 0; i < Voices.Num(); ++i)
	{
		if (!Voices[i].IsValid() || !Rules.Voices.IsValidIndex(i) || Rules.Voices[i].bGone) continue;
		const FVector D = (Voices[i]->GetActorLocation() - Player->GetActorLocation()) * FVector(1, 1, 0);
		const float X = FVector::DotProduct(D.GetSafeNormal(), FRotator(0, Player->GetControlRotation().Yaw, 0).Vector());
		if (D.Size() < 4000 && X > Dot) { Dot = X; Best = i; }
	}
	return Best;
}

void ALLRingGame::Cover()
{
	if (bQuitAsk || Stage != ELLStage::Road || !Player->bLantern) return;
	Player->SetCovered(!Player->bCovered);
	Rules.Log(TEXT("cover"), Player->bCovered ? TEXT("on") : TEXT("off"));
}

bool ALLRingGame::CanStrip() const
{
	const R::FHollow* H = const_cast<ALLRingGame*>(this)->Hollow();
	if (!H || !Thing.IsValid() || Stiff <= 0 || Rules.IsWeak(*H) || !NearTo(Thing->GetActorLocation(), 270)) return false;
	return Facing(Thing->GetActorLocation(), .5f);
}

void ALLRingGame::RaiseLight()
{
	if (bQuitAsk || Stage != ELLStage::Road || Player->bFrozen) return;
	if (Phase == EPhase::Day)
	{
		// 나루 신호: 두 번 빠르게, 숨 한 번, 한 번
		if (bFerryDone || !NearTo(Dock(), 520)) return;
		Player->Flare();
		UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")), .5f);
		for (const auto& B : Ring.Birds) if (B.IsValid()) UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("chirp")), B->GetActorLocation(), .5f, FMath::FRandRange(.9f, 1.2f));
		const double Now = Rules.Clock;
		Flares.Add(Now);
		Rules.Log(TEXT("signal"), FString::Printf(TEXT("%.2f"), Now));
		const int32 N = Flares.Num();
		if (N >= 3)
		{
			const double A = Flares[N - 2] - Flares[N - 3], B = Flares[N - 1] - Flares[N - 2];
			if (A <= 1.6 && B >= 1.8 && B <= 5.0)
			{
				bFerryDone = true; Flares.Reset();
				Rules.Log(TEXT("ferry"), TEXT("ok"));
				Tell(TEXT("r_ferry_ok"), [this]
				{
					if (const TWeakObjectPtr<ALLFigure>* M = People.Find(TEXT("mulsae")); M && M->IsValid()) (*M)->Destroy();
					ALLFigure* F = Spawn(TEXT("mulsae"), Dock() + FVector(-160, -260, 0), true);
					People.Add(TEXT("mulsae"), F);
					LLWorld::Shape(GetWorld(), TEXT("Cube"), Dock() + FVector(0, 420, 10), {520, 170, 50}, LLWorld::Flat({.10f, .07f, .045f}), FRotator(0, 0, 0), false);
				});
			}
		}
		return;
	}
	if (OilLeft <= 0) return;
	if (Phase == EPhase::Raid)
	{
		if (!Spider || Raid.Spider != ELLSpider::Loose || Stun > 0) return;
		Player->Flare(); OilLeft -= FlareOil;
		UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")), .7f);
		Rules.Log(TEXT("flare"), TEXT("spider"));
		const FVector S = Spider->GetActorLocation();
		if (!NearTo(S, 1150) || !Facing(S, .3f)) return;
		const bool bHold = Guard.IsValid() && Raid.Boran < 0 && FVector::Dist2D(Guard->GetActorLocation(), S) < 1300;
		if (!Spider->Freeze(bHold ? 4.6f : 3.2f)) { Say(FString(), TEXT("(거미가 몸을 돌려 불빛을 등진다. 바퀴만 번쩍인다.)"), nullptr); return; }
		if (bHold && !bRope) { bRope = true; Say(FString(), TEXT("(보란이 거미 다리 하나에 밧줄을 감아 당긴다. 거미가 그 자리에 붙는다.)"), nullptr); }
		return;
	}
	if (Phase != EPhase::Night) return;
	if (R::FHollow* H = Hollow())
	{
		if (!Thing.IsValid() || H->Fate != ELLFate::None) return;
		if (Rules.IsWeak(*H))
		{
			if (IsTalking() || !NearTo(Thing->GetActorLocation(), 420) || !Rules.Burn(*H)) return;
			UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")));
			const FVector Base(Thing->GetActorLocation().X, Thing->GetActorLocation().Y, 0);
			for (int32 i = 0; i < 11; ++i)
			{
				const float A = i * 2.4f, Tall = 45 + (i * 37) % 75;
				AActor* Tongue = LLWorld::Shape(GetWorld(), TEXT("Cone"), Base + FVector(FMath::Cos(A) * (30 + i * 2), FMath::Sin(A) * (30 + i * 2), Tall / 2), {17, 17, Tall}, LLWorld::Glow({4.2f, 1.3f + i % 3 * .4f, .25f}), FRotator((i * 5) % 11 - 5, 0, (i * 7) % 13 - 6), false);
				Tongue->SetLifeSpan(6 + (i % 4) * .35f);
			}
			Tell(H->Who == TEXT("yeoul") ? TEXT("burn") : TEXT("r_h1_burn"), [this]
			{
				UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("gone")), .7f);
				if (Thing.IsValid()) Thing->Destroy();
				ShowLamps(false);
			}, false);
			return;
		}
		Player->Flare(); OilLeft -= FlareOil;
		UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")), .7f);
		Rules.Log(TEXT("flare"));
		const FVector D = Thing->GetActorLocation() - Player->GetActorLocation();
		if (D.Size2D() < 1200 && Facing(Thing->GetActorLocation(), .3f)) { Stiff = StiffFor; Thing->Stop(); }
		return;
	}
	if (NightKind == R::ENight::Soeun && Rules.Soeun == TEXT("dark"))
	{
		const int32 V = AimedVoice();
		if (V < 0) return;
		Player->Flare(); OilLeft -= FlareOil;
		UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("flare")), .7f);
		const bool bReal = Rules.Voices[V].bReal;
		Rules.Repel(V);
		const FLLRoad& Rd = Story.Road[TEXT("soeun")];
		Hush();
		ALLFigure* A = Voices[V].Get();
		if (bReal)
		{
			Say(TEXT("soeun"), Rd.Glare, A, nullptr, FString(), true);
			const FVector P = Player->GetActorLocation();
			A->LookAt = nullptr; A->WalkTo(P + (A->GetActorLocation() - P).GetSafeNormal2D() * 5200, 560); A->SetLifeSpan(9);
			Say(FString(), TEXT("(자갈을 박차고 뛰어가는 소리. 우는 소리가 멀어진다.)"), nullptr);
			return;
		}
		TWeakObjectPtr<ALLFigure> Wk = A;
		Say(TEXT("soeun"), Rd.GlareFake, A, [this, Wk] { if (Wk.IsValid()) { UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("gone")), Wk->GetActorLocation(), 1, 1, 0, LLWorld::Falloff(500, 4000)); Wk->Collapse(); } }, FString(), true);
		Say(FString(), TEXT("(옷이 비어서 주저앉는다. 자갈 위에 젖은 장갑 한 짝이 남았다.)"), nullptr);
	}
}

// ---------- 넷째 날 아침: 수레거미 ----------

FVector ALLRingGame::SafeSpot(const FVector& From) const
{
	FVector Best = LLWorld::StartSpot() * FVector(1, 1, 0);
	float D = FVector::Dist2D(From, Best);
	for (int32 r = 0; r < R::Roads; ++r)
		for (int32 i = 0; i < R::Slots; ++i)
			if (Rules.Road[r].State[i] == ELLLamp::Lit && FVector::Dist2D(From, LampAt(r, i)->GetActorLocation()) < D) { Best = LampAt(r, i)->GetActorLocation(); D = FVector::Dist2D(From, Best); }
	return Best;
}

void ALLRingGame::StartRaid()
{
	Phase = EPhase::Raid; Stage = ELLStage::Road; bOut = false; Stun = 0; ChargeWait = 2; GuardWait = 0; SpiderAway = 0; bRope = false;
	Oil = 1; WarnStep = 0; DarkFor = 0;
	Player->SetLantern(true);
	Built.Hook->SetActorHiddenInGame(true); Built.Door->SetActorHiddenInGame(true); Built.Door->SetActorEnableCollision(false);
	const int32 SR = Rules.SpiderRoad;
	int32 Last = -1;
	for (int32 i = 0; i < R::Slots; ++i) if (Rules.Road[SR].State[i] != ELLLamp::Hole) Last = i;
	const float D = R::Spot(FMath::Max(Last, 0)) + 5500;
	OilFull = OilLeft = 420 + D / 250;   // 먼 길이면 오가는 만큼 더 든다
	const bool bSwap = Seed % 2 == 1;
	BellAt[bSwap ? 1 : 0] = Side(SR, D - 1400, -2300);
	BellAt[bSwap ? 0 : 1] = Side(SR, D + 1300, 2300);
	Raid = FLLRaid();
	Raid.OnLog = [this](const FString& K, const FString& X) { Rules.Log(K, X); };
	Spider = GetWorld()->SpawnActor<ALLSpider>(LLRingMap::Road(SR, D), FRotator::ZeroRotator);
	Spider->Setup();
	Spider->Circle(LLRingMap::Road(SR, D), 650);
	if (People.Contains(TEXT("boran"))) { People[TEXT("boran")]->Destroy(); People.Remove(TEXT("boran")); }
	bGuardHurt = false;
	Guard = Spawn(TEXT("boran"), Player->GetActorLocation() + FVector(120, -110, 0), true);
	Guard->Gap = 360;
	Guard->Follow(Player.Get());
	Rules.Log(TEXT("out"), FString(TEXT("raid ")) + R::Key(SR));
}

void ALLRingGame::StartBells()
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
	Tell(Guard.IsValid() && !bGuardHurt ? TEXT("raid_bells") : TEXT("raid_bells_hurt"), nullptr, false);
}

bool ALLRingGame::CanHook() const
{
	if (Phase != EPhase::Raid || !Spider || Raid.Spider != ELLSpider::Loose || !Spider->IsFrozen() || Stun > 0) return false;
	return NearTo(Spider->GetActorLocation(), 500) && Facing(Spider->GetActorLocation(), .45f);
}

int32 ALLRingGame::PorterHere() const
{
	if (Phase != EPhase::Raid) return -1;
	for (int32 i = 0; i < Porters.Num(); ++i)
		if (Porters[i].IsValid() && Raid.Porters[i].State == ELLPorter::Out && Raid.BellsOn() && Raid.Boran != i && NearTo(Porters[i]->GetActorLocation(), 330)) return i;
	return -1;
}

void ALLRingGame::EndRaid(bool bFell)
{
	Hush();
	if (bFell) Raid.Fall(); else Raid.Home();
	Rules.RaidDone(Rules.SpiderRoad, Raid);
	SaveJournal();
	TArray<FString> Who;
	for (const TCHAR* W : Regulars) Who.Add(W);
	for (const TCHAR* W : Returnees) if (Rules.IsHome(W)) Who.Add(W);
	Phase = EPhase::Morning;
	Arrive(TEXT("나흘째 낮"), FString(Raid.Spider == ELLSpider::Bound ? TEXT("거미는 묶였다.") : Raid.Spider == ELLSpider::Fled ? TEXT("거미는 달아났다.") : TEXT("거미는 아직 길에 앉아 있다.")) + TEXT(" 해가 지기 전에 기둥을 더 세울 수 있다."), Who, nullptr);
}

void ALLRingGame::TickRaid(float Dt)
{
	const FVector Me = Player->GetActorLocation();
	if (IsOutside() && FVector::Dist2D(Me, FVector::ZeroVector) > 300) bOut = true;
	if (Stun > 0 && (Stun -= Dt) <= 0) Player->bFrozen = false;
	if (bOut && IsOutside())
	{
		OnRescued = [this] { EndRaid(true); };
		if (SpendOil(Dt)) return;
	}
	if (bOut && !IsOutside()) { EndRaid(false); return; }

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
				Porters[i]->WalkTo(BellAt[i] + (BellAt[i] - Spider->GetActorLocation()).GetSafeNormal2D() * 4000, 140);
				Porters[i]->SetLifeSpan(25);
			}
		Say(FString(), TEXT("(방울 소리가 멀어지다가 끊겼다.)"), nullptr);
	}
	for (int32 i = 0; i < Porters.Num(); ++i)
	{
		ALLFigure* F = Porters[i].Get();
		const ELLPorter St = Raid.Porters[i].State;
		if (!F || (St != ELLPorter::WithMe && St != ELLPorter::WithBoran)) continue;
		const FVector P = F->GetActorLocation(), Safe = SafeSpot(P);
		if (FVector::Dist2D(P, Safe) > 600 && !InTavern(P)) continue;
		Raid.Settle(i);
		F->Stop(); F->Kneel();
		Tell(TEXT("raid_rest_") + F->Who, nullptr, false);
		if (St == ELLPorter::WithBoran && Guard.IsValid()) Guard->Follow(Player.Get());
	}
	if (Guard.IsValid() && Raid.Boran >= 0 && Porters.IsValidIndex(Raid.Boran) && Porters[Raid.Boran].IsValid())
	{
		const int32 I = Raid.Boran;
		ALLFigure* F = Porters[I].Get();
		if (Raid.Porters[I].State == ELLPorter::Out && FVector::Dist2D(Guard->GetActorLocation(), F->GetActorLocation()) < 220 && Raid.Reach(I, true))
		{
			RingLeft[I] = 1e9f;
			Tell(TEXT("raid_reach_") + F->Who, nullptr, false);
			F->Rise(); F->Pace = 230; F->Follow(Guard.Get());
			Guard->WalkTo(SafeSpot(F->GetActorLocation()) + FVector(0, -160, 0), 210);
		}
	}
	if (!Spider || Raid.Spider != ELLSpider::Loose) return;
	const FVector S = Spider->GetActorLocation();
	const float D = FVector::Dist2D(S, Me);
	SpiderAway = D > 2600 && Raid.Stopped > 0 ? SpiderAway + Dt : 0;
	if (SpiderAway > 15 && Raid.Flee())
	{
		float RD = 0; const int32 Rd = Nearest(S, &RD);
		Spider->Run(S + Tangent(FMath::Max(Rd, 0), RD) * 30000);
		Say(FString(), TEXT("(바퀴 소리가 멀어진다. 거미가 길 끝 너머로 달아났다.)"), nullptr);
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
		Tell(Raid.BoranHurt() ? TEXT("raid_hurt") : TEXT("raid_block"), nullptr, false);
		return;
	}
	Player->LaunchCharacter((Me - S).GetSafeNormal2D() * 650 + FVector(0, 0, 220), true, true);
	Player->bFrozen = true; Stun = 1.4f;
	OilLeft -= 45;
	UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("grab")), .6f);
	Say(FString(), TEXT("(거미 다리에 걷어차여 넘어졌다. 등잔이 기울어 기름이 쏟아졌다.)"), nullptr);
}

// ---------- 매 순간 ----------

void ALLRingGame::Tick(float Dt)
{
	AGameModeBase::Tick(Dt);
	if (!Common(Dt)) return;
	Rules.Clock += Dt;
	const FVector At = Player->GetActorLocation();
	LLWorld::MoveSky2D(Built, At);

	// 켜진 길은 걷기 좋고, 짐을 지면 느리다
	float D = 0;
	const int32 Rd = IsOutside() ? Nearest(At, &D) : -1;
	const bool bLitHere = Rd >= 0 && D < Rules.Count(Rd, ELLLamp::Lit) * R::Gap + 1500 && Rules.Count(Rd, ELLLamp::Lit) > 0;
	float Speed = bLitHere || (Rd >= 0 && D < 2500) ? 560 : 380;
	if (Rules.bShoulder) Speed = 380;
	Player->GetCharacterMovement()->MaxWalkSpeed = Speed;
	for (ALLLamp* L : Lamps) if (L) L->SetShadow(FVector::Dist2D(L->GetActorLocation(), At) < 3400);

	// 종마루의 종: 울리는 동안 땅이 멈춘다
	BellClock += Dt;
	const bool bRing = BellRings();
	if (bRing && !bBellWas) UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("toll")), LLRingMap::BellAt(), 1, 1, 0, LLWorld::Falloff(3000, 60000));
	bBellWas = bRing;
	Sway = FMath::FInterpTo(Sway, bRing ? 0.f : 900.f, Dt, bRing ? 2.5f : .6f);
	if (Ring.Bell.IsValid()) Ring.Bell->SetActorRotation(FRotator(0, 0, bRing ? 14 * FMath::Sin(Rules.Clock * 3.1f) : 0));
	if (FMath::Abs(Sway - LastSway) > 8)
	{
		LastSway = Sway;
		for (int32 i = R::Gate(R::N); i < R::Slots; ++i)
			if (Rules.Road[R::N].State[i] == ELLLamp::Hole) if (ALLLamp* L = LampAt(R::N, i)) L->Place(LampSpot(R::N, i), Yaw(R::N, R::Spot(i)));
	}

	if (Phase == EPhase::Day && Stage == ELLStage::Road) TickDay(Dt);
	else if (Phase == EPhase::Raid && Stage == ELLStage::Road) TickRaid(Dt);
	else if (Phase == EPhase::Night && Stage == ELLStage::Road) { if (NightKind == R::ENight::Soeun) TickSoeun(Dt); else TickHunt(Dt); }
	else if (Phase == EPhase::Market && Stage == ELLStage::Road && !IsOutside() && bOut) Finish();
	else if (Phase == EPhase::Market && IsOutside()) bOut = true;
}

void ALLRingGame::TickDay(float Dt)
{
	if (IsOutside()) bOut = true;
	DayLeft -= Dt;
	if (!bDuskWarned && DayLeft < 60) { bDuskWarned = true; Tell(TEXT("r_dusk_warn")); }
	if (DayLeft <= 0)
	{
		if (!IsOutside()) { EndDay(false); return; }
		if (DayLeft + Dt > 0) { Tell(TEXT("r_dusk")); OilFull = OilLeft = 200; Oil = 1; WarnStep = 0; DarkFor = 0; }
		OnRescued = [this] { EndDay(true); };
		if (SpendOil(Dt)) return;
	}
	Zones(Dt);
}

void ALLRingGame::Zones(float Dt)
{
	const FVector Me = Player->GetActorLocation();
	// 사슴: 등불 반대쪽으로 달아난다. 우리 문으로만 들어간다
	if (!bDeerDone)
	{
		// 떼로 움직인다: 등불에 놀란 사슴 곁의 사슴도 같은 쪽으로 달아나고, 흩어진 사슴은 떼 쪽으로 모인다
		const FVector Door = PenDoor(), C0 = Pen();
		TArray<FVector> Scare; Scare.Init(FVector::ZeroVector, Deer.Num());
		FVector Herd = FVector::ZeroVector; int32 Loose = 0;
		for (int32 i = 0; i < Deer.Num(); ++i)
		{
			if (!Deer[i].IsValid()) continue;
			const FVector P = Deer[i]->GetActorLocation();
			if (InPen(P)) continue;
			Herd += P; ++Loose;
			if (FVector::Dist2D(P, Me) < 1100 && Player->bLantern && !Player->bCovered) Scare[i] = (P - Me).GetSafeNormal2D();
		}
		if (Loose) Herd /= Loose;
		for (int32 i = 0; i < Deer.Num(); ++i)
		{
			if (!Deer[i].IsValid() || !Scare[i].IsZero() || InPen(Deer[i]->GetActorLocation())) continue;
			for (int32 k = 0; k < Deer.Num(); ++k)
				if (k != i && !Scare[k].IsZero() && Deer[k].IsValid() && FVector::Dist2D(Deer[i]->GetActorLocation(), Deer[k]->GetActorLocation()) < 900) { Scare[i] = Scare[k] * .85f; break; }
		}
		for (int32 i = 0; i < Deer.Num(); ++i)
		{
			AActor* A = Deer[i].Get();
			if (!A) continue;
			const FVector P = A->GetActorLocation();
			const bool bIn = InPen(P);
			FVector V = FVector::ZeroVector;
			const bool bDriven = Player->bLantern && !Player->bCovered && FVector::Dist2D(P, Me) < 2600;   // 등불 든 사람이 몰고 있을 때만
			if (!bIn && bDriven && P.Y < C0.Y - PenHalf() + 60 && FVector::Dist2D(P, Door) < 1500) V = ((FMath::Abs(P.X - C0.X) < 330 ? C0 : Door) - P).GetSafeNormal2D() * 300;   // 문 가까이 오면 풀 냄새를 맡고 스스로 들어간다
			else if (!Scare[i].IsZero()) V = Scare[i] * 420;
			else if (!bIn && FVector::Dist2D(P, C0) > 3000) V = (C0 - P).GetSafeNormal2D() * 90;   // 밭에서 너무 멀어지면 풀 있는 쪽으로 돌아온다
			else if (!bIn && Loose > 1 && FVector::Dist2D(P, Herd) > 450) V = (Herd - P).GetSafeNormal2D() * 80;
			else V = FVector(FMath::Sin(Rules.Clock * .3f + i * 2), FMath::Cos(Rules.Clock * .23f + i), 0) * 40;
			for (int32 k = 0; k < Deer.Num(); ++k) if (k != i && Deer[k].IsValid()) { const FVector O = P - Deer[k]->GetActorLocation(); if (O.Size2D() < 220) V += O.GetSafeNormal2D() * 120; }
			FVector N = P + V * Dt;
			const FVector C = Pen();
			if (bIn) { N.X = FMath::Clamp(N.X, C.X - PenHalf() + 70, C.X + PenHalf() - 70); N.Y = FMath::Clamp(N.Y, C.Y - PenHalf() + 70, C.Y + PenHalf() - 70); }
			else
			{
				// 울타리: 문(북쪽 가운데) 말고는 못 넘는다. 막히면 한 축으로 미끄러진다
				auto Blocked = [&C](const FVector& Q) { return FMath::Abs(Q.X - C.X) < PenHalf() + 40 && FMath::Abs(Q.Y - C.Y) < PenHalf() + 40 && !(FMath::Abs(Q.X - C.X) < 380 && Q.Y < C.Y); };
				if (Blocked(N)) N = !Blocked(FVector(N.X, P.Y, 0)) ? FVector(N.X, P.Y, 0) : !Blocked(FVector(P.X, N.Y, 0)) ? FVector(P.X, N.Y, 0) : P;
			}
			N.Z = 0;
			if (!V.IsNearlyZero()) A->SetActorRotation(FRotator(0, V.Rotation().Yaw, 0));
			A->SetActorLocation(N);
			if (!bIn && InPen(N)) { Rules.Log(TEXT("deer_in"), FString::FromInt(i)); Tell(TEXT("r_deer_pen")); }
		}
		if (InPenAll()) { bDeerDone = true; Rules.Log(TEXT("deer"), TEXT("done")); Tell(TEXT("r_deer_done")); }
	}
	// 나루 신호를 틀렸다
	if (Flares.Num() && Rules.Clock - Flares.Last() > 6) { Flares.Reset(); Tell(TEXT("r_ferry_wrong")); }
	// 숲: 가리지 않은 불은 새가 먹는다
	BirdShow -= Dt;
	if (InForest(Me) && !Rules.Road[R::W].bMet && Player->bLantern && !Player->bCovered)
	{
		Forest += Dt;
		if (ForestWarn == 0 && Forest > 2.5f) { ForestWarn = 1; BirdShow = 3; Tell(TEXT("r_forest_birds")); UGameplayStatics::PlaySound2D(this, LLWorld::Sound(TEXT("chirp")), .8f); }
		if (Forest > 8)
		{
			Forest = 0; ForestWarn = 0;
			Hush(); Tell(TEXT("r_forest_eaten"));
			Rules.Log(TEXT("forest"), TEXT("eaten"));
			Player->SetActorLocation(LLRingMap::Road(R::W, 49000) + FVector(0, 0, 100));
			if (Cart && Cart->Puller.IsValid()) Cart->Puller = nullptr;
		}
	}
	else Forest = FMath::Max(0.f, Forest - Dt);
	// 솔이의 휘파람
	if (Guide.IsValid() && GuideAt > 0 && !bGuided)
	{
		const TArray<FVector> Path = ForestPath();
		Whistle += Dt;
		if (Whistle > 3.2f) { Whistle = 0; UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("whistle")), Guide->GetActorLocation() + FVector(0, 0, 160), .9f, 1, 0, LLWorld::Falloff(800, 7000)); }
		if (!Guide->bMoving && NearTo(Guide->GetActorLocation(), 900))
		{
			if (GuideAt < Path.Num()) { Guide->WalkTo(Path[GuideAt], 260); ++GuideAt; }
			else { bGuided = true; Rules.Log(TEXT("guide"), TEXT("clearing")); Tell(TEXT("r_forest_meet")); }
		}
	}
}

void ALLRingGame::TickHunt(float Dt)
{
	const FVector Me = Player->GetActorLocation();
	if (IsOutside() && FVector::Dist2D(Me, FVector::ZeroVector) > 300) bOut = true;
	if (bOut && IsOutside())
	{
		OnRescued = [this] { EndNight(true); };
		if (SpendOil(Dt)) return;
	}
	if (bOut && !IsOutside()) { EndNight(false); return; }
	R::FHollow* H = Hollow();
	if (!H || !Thing.IsValid() || H->Fate != ELLFate::None || Rules.IsWeak(*H)) return;
	Stiff = FMath::Max(0.f, Stiff - Dt);
	WalkWait -= Dt;
	const FVector T = Thing->GetActorLocation();
	const float Dist = FVector::Dist2D(T, Me);
	if (Stiff > 0 || WalkWait > 0 || Dist > 2600) return;
	// 켜진 등 아래로는 들어오지 않는다
	float MeD = 0, TD = 0;
	const int32 MyRoad = Nearest(Me, &MeD); Nearest(T, &TD);
	const float Edge = Rules.Road[H->Road].bTonight ? Rules.Count(H->Road, ELLLamp::Lit) * R::Gap + 1600 : 0;
	if (MyRoad == H->Road && MeD < Edge) { if (TD < Edge + 60) Thing->Stop(); else Thing->WalkTo(LLRingMap::Road(H->Road, Edge), 140); return; }
	const bool bBack = !Facing(T, 0);
	Thing->WalkTo(Me, (120 + 45 * H->Stripped) * (bBack ? 1.7f : 1));
	if (Dist < 115) { Thing->Stop(); Hush(); OnRescued = [this] { EndNight(true); }; Blackout(); }
}

void ALLRingGame::TickSoeun(float Dt)
{
	const FVector Me = Player->GetActorLocation();
	if (IsOutside() && FVector::Dist2D(Me, FVector::ZeroVector) > 300) bOut = true;
	if (bOut && IsOutside())
	{
		OnRescued = [this] { EndNight(true); };
		if (SpendOil(Dt)) return;
	}
	if (bOut && !IsOutside()) { EndNight(false); return; }
	if (Rules.Soeun != TEXT("dark") || Voices.Num() || Rules.Voices.Num() == 0) return;
	const FVector Meet = LLRingMap::Road(R::N, 70000);
	if (FVector::Dist2D(Me, Meet) > 2600) return;
	bNotebook = true;
	const FLLRoad& Rd = Story.Road[TEXT("soeun")];
	const FVector Fwd = Tangent(R::N, 70000);
	for (int32 i = 0; i < Rules.Voices.Num(); ++i)
		Voices.Add(Spawn(TEXT("soeun"), Meet + Fwd * 1200 + FVector(-Fwd.Y, Fwd.X, 0) * (i == 0 ? 480 : -480), Rules.Voices[i].bReal));
	for (int32 i = 0; i < 2 && i < Rd.Far.Num(); ++i) Say(TEXT("soeun"), Rd.Far[i], Voices[i].Get(), nullptr, FString(), true);
	Rules.Log(TEXT("meet_soeun"));
}
