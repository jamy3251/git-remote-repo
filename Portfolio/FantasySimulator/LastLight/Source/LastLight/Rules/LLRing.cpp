#include "Rules/LLRing.h"
#include "Dom/JsonObject.h"
#include "HAL/FileManager.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

int32 FLLRing::Gate(int32 R)
{
	static const int32 G[Roads] = {8, 12, 12, 11};
	return R >= 0 && R < Roads ? G[R] : Slots;
}
const TCHAR* FLLRing::Key(int32 R) { static const TCHAR* K[] = {TEXT("N"), TEXT("E"), TEXT("S"), TEXT("W")}; return K[FMath::Clamp(R, 0, 3)]; }
FString FLLRing::Ko(int32 R) { static const TCHAR* K[] = {TEXT("북쪽 종마루"), TEXT("동쪽 버들밭"), TEXT("남쪽 여울 나루"), TEXT("서쪽 바늘솔 숲")}; return K[FMath::Clamp(R, 0, 3)]; }
FString FLLRing::Short(int32 R) { static const TCHAR* K[] = {TEXT("북"), TEXT("동"), TEXT("남"), TEXT("서")}; return K[FMath::Clamp(R, 0, 3)]; }

FLLRing::FLLRing()
{
	for (FRoad& R : Road) R.State.Init(ELLLamp::Hole, Slots);
	Hollows[0].Who = TEXT("yeoul"); Hollows[0].Road = E; Hollows[0].Night = 2; Hollows[0].Facts = {TEXT("peel"), TEXT("shoe"), TEXT("debt")};
	Hollows[1].Who = TEXT("galmae"); Hollows[1].Road = S; Hollows[1].Night = 5; Hollows[1].Facts = {TEXT("gal_knot"), TEXT("gal_fish"), TEXT("gal_oar")};
}

void FLLRing::Log(const FString& Kind, const FString& Detail)
{
	int32 Lit = 0;
	for (int32 r = 0; r < Roads; ++r) Lit += Count(r, ELLLamp::Lit);
	Journal.Add(FString::Printf(TEXT("{\"t\":%.1f,\"day\":%d,\"kind\":\"%s\",\"detail\":\"%s\",\"lit\":%d,\"oil\":%d,\"stock\":%d}"), Clock, Day, *Kind, *Detail.ReplaceCharWithEscapedChar(), Lit, Oil, Stock));
}

// ---------- 기둥 ----------

int32 FLLRing::Count(int32 R, ELLLamp S) const
{
	int32 C = 0;
	for (const ELLLamp X : Road[R].State) C += X == S;
	return C;
}

int32 FLLRing::Next(int32 R) const
{
	for (int32 i = 0; i < Slots; ++i) if (Road[R].State[i] == ELLLamp::Hole || Road[R].State[i] == ELLLamp::Post) return i;
	return Slots;
}

int32 FLLRing::Built(int32 R) const { return Slots - Count(R, ELLLamp::Hole); }

bool FLLRing::Load()
{
	const int32 C = FMath::Min(CartMax - Cart, Stock);
	if (C <= 0) return false;
	Stock -= C; Cart += C;
	Log(TEXT("load"), FString::FromInt(C));
	return true;
}

bool FLLRing::Take()
{
	if (bShoulder || Cart <= 0) return false;
	--Cart; bShoulder = true;
	return true;
}

bool FLLRing::PutBack()
{
	if (!bShoulder || Cart >= CartMax) return false;
	++Cart; bShoulder = false;
	return true;
}

bool FLLRing::Plant(int32 R, bool bPlayOk)
{
	if (R < 0 || R >= Roads) return false;
	const int32 I = Next(R);
	if (!bShoulder || I >= Slots || Road[R].State[I] != ELLLamp::Hole || (NeedsPlay(R, I) && !bPlayOk)) return false;
	bShoulder = false; Road[R].State[I] = ELLLamp::Post;
	// 순서는 칸마다 처음 세운 것만 적는다. 쓰러진 기둥을 다시 세운 것은 새 걸음이 아니다
	int32 Had = 0;
	for (const FString& O : Order) Had += O == Key(R);
	if (Had <= I) Order.Add(Key(R));
	Log(TEXT("plant"), FString::Printf(TEXT("%s %d"), Key(R), I + 1));
	return true;
}

bool FLLRing::Light(int32 R)
{
	if (R < 0 || R >= Roads) return false;
	const int32 I = Next(R);
	if (I >= Slots || Road[R].State[I] != ELLLamp::Post) return false;
	Road[R].State[I] = ELLLamp::Lit;
	Log(TEXT("light"), FString::Printf(TEXT("%s %d"), Key(R), I + 1));
	return true;
}

// ---------- 해 질 녘 ----------

int32 FLLRing::Cost(int32 R) const
{
	int32 C = 0;
	for (int32 s = 0; s < Slots / PerSeg; ++s)
		for (int32 i = s * PerSeg; i < (s + 1) * PerSeg; ++i) if (Road[R].State[i] != ELLLamp::Hole) { ++C; break; }
	return C;
}

int32 FLLRing::NightCost() const
{
	int32 C = TavernOil;
	for (int32 r = 0; r < Roads; ++r) if (Road[r].bTonight) C += Cost(r);
	return C;
}

bool FLLRing::Toggle(int32 R)
{
	if (R < 0 || R >= Roads) return false;
	if (Road[R].bTonight) { Road[R].bTonight = false; return true; }
	if (Cost(R) == 0 || NightCost() + Cost(R) > Oil) return false;
	Road[R].bTonight = true;
	return true;
}

TArray<int32> FLLRing::Dusk()
{
	// 낮에 기둥을 더 세워 값이 오르면 뒤쪽 길부터 끈다
	for (int32 r = Roads - 1; r >= 0 && NightCost() > Oil; --r) Road[r].bTonight = false;
	Oil = FMath::Max(0, Oil - NightCost());
	TArray<int32> New;
	FString Which;
	for (int32 r = 0; r < Roads; ++r)
	{
		FRoad& X = Road[r];
		if (Cost(r) == 0) X.bTonight = false;
		for (ELLLamp& L : X.State) if (L != ELLLamp::Hole) L = X.bTonight ? ELLLamp::Lit : ELLLamp::Out;
		if (X.bTonight) Which += Key(r);
		if (IsOpen(r) && !X.bJoined) { X.bJoined = true; New.Add(r); Log(TEXT("joined"), Key(r)); }
	}
	Log(TEXT("dusk"), Which.IsEmpty() ? TEXT("-") : Which);
	return New;
}

void FLLRing::Meet(int32 R)
{
	if (R < 0 || R >= Roads || Road[R].bMet) return;
	Road[R].bMet = true;
	Log(TEXT("met"), Key(R));
}

// ---------- 아침 ----------

int32 FLLRing::Workers() const
{
	int32 C = 0;
	for (const auto& P : Resting) C += P.Value <= 0;
	return C;
}

int32 FLLRing::Income() const { return BaseOil + (Road[S].bJoined ? TradeOil : 0) + (Road[E].bJoined ? FoodOil : 0) + Workers(); }
int32 FLLRing::PostsToday() const { return DayPosts + (Road[W].bJoined ? TimberPosts : 0); }

TArray<int32> FLLRing::Morning()
{
	TArray<int32> Fell;
	++Day;
	// 꺼진 등이 있는 길은 밤사이 가장 바깥 기둥이 쓰러진다. 종마루의 종이 밤에도 울리면 멈춘다.
	if (!Road[N].bJoined)
		for (int32 r = 0; r < Roads; ++r)
		{
			if (!Count(r, ELLLamp::Out)) continue;
			for (int32 i = Slots - 1; i >= 0; --i)
				if (Road[r].State[i] != ELLLamp::Hole) { Road[r].State[i] = ELLLamp::Hole; Fell.Add(r); Log(TEXT("fall"), FString::Printf(TEXT("%s %d"), Key(r), i + 1)); break; }
		}
	for (auto& P : Resting) if (P.Value > 0) --P.Value;
	Oil += Income();
	Stock += PostsToday() + Cart + (bShoulder ? 1 : 0);
	Cart = 0; bShoulder = false;
	Log(TEXT("morning"), FString::Printf(TEXT("income=%d posts=%d"), Income(), PostsToday()));
	return Fell;
}

void FLLRing::Returned(const FString& Who)
{
	if (Resting.Contains(Who)) return;
	Resting.Add(Who, Road[E].bJoined ? RestHerbs : Rest);
	Log(TEXT("returned"), Who);
}

// ---------- 빈것 ----------

FLLRing::ENight FLLRing::Tonight() const
{
	if (Day >= Days) return ENight::End;
	if (Day == Hollows[0].Night && Hollows[0].Fate == ELLFate::None) return ENight::Hollow0;
	if (Day == Hollows[1].Night && Hollows[1].Fate == ELLFate::None) return ENight::Hollow1;
	if ((Day == 3 || Day == 4 || Day == 6) && Soeun == TEXT("dark"))
	{
		if (Road[N].bMet) return ENight::Soeun;
		if (Day == 3) return ENight::Knock;
		if (Day == 6) return ENight::Alone;
	}
	return ENight::None;
}

FLLRing::FHollow* FLLRing::HollowTonight()
{
	const ENight T = Tonight();
	return T == ENight::Hollow0 ? &Hollows[0] : T == ENight::Hollow1 ? &Hollows[1] : nullptr;
}

bool FLLRing::Strip(FHollow& H)
{
	if (H.Fate != ELLFate::None || IsWeak(H)) return false;
	++H.Stripped;
	Log(TEXT("strip"), FString::Printf(TEXT("%s %d"), *H.Who, H.Stripped));
	return true;
}

TArray<FString> FLLRing::CallsLeft(const FHollow& H) const
{
	TArray<FString> Out;
	for (const FString& F : H.Facts) if (Known.Contains(F) && !H.Answered.Contains(F)) Out.Add(F);
	return Out;
}

bool FLLRing::Call(FHollow& H, const FString& Fact)
{
	if (H.Fate != ELLFate::None || !IsWeak(H) || !CallsLeft(H).Contains(Fact)) return false;
	H.Answered.Add(Fact);
	Log(TEXT("call"), Fact);
	return true;
}

bool FLLRing::Burn(FHollow& H)
{
	// 손을 내민 사람에게 불을 붙일 수는 없다
	if (H.Fate != ELLFate::None || !IsWeak(H) || HasAnswered(H)) return false;
	H.Fate = ELLFate::Burned;
	Oil += SoulOil;
	// 그 길은 오늘 밤 혼기름으로 끝까지 켜진다
	FRoad& X = Road[H.Road];
	if (!X.bTonight && Cost(H.Road) > 0) { Oil = FMath::Max(0, Oil - Cost(H.Road)); X.bTonight = true; }
	for (ELLLamp& L : X.State) if (L != ELLLamp::Hole) L = ELLLamp::Lit;
	Log(TEXT("fate"), H.Who + TEXT(" burned"));
	return true;
}

bool FLLRing::Bring(FHollow& H)
{
	if (H.Fate != ELLFate::None || !HasAnswered(H)) return false;
	H.Fate = ELLFate::Called;
	Log(TEXT("fate"), H.Who + TEXT(" called"));
	Returned(H.Who);
	return true;
}

bool FLLRing::Leave(FHollow& H, bool bFell)
{
	if (H.Fate != ELLFate::None) return false;
	H.Fate = bFell ? ELLFate::Fell : ELLFate::Left;
	Log(TEXT("fate"), H.Who + (bFell ? TEXT(" fell") : TEXT(" left")));
	return true;
}

// ---------- 소은 ----------

void FLLRing::StartVoices(int32 InSeed)
{
	Voices.Reset();
	Voices.AddDefaulted(2);
	Voices[(InSeed + SoeunTries) % 2].bReal = true;
	Log(TEXT("voices"), FString::FromInt(SoeunTries));
}

FLLRing::EAnswer FLLRing::Ask(int32 V, const FString& Fact, bool bPublic)
{
	if (!Voices.IsValidIndex(V)) return EAnswer::Fake;
	FVoice& X = Voices[V];
	const bool bAgain = X.Asked.Contains(Fact);
	X.Asked.Add(Fact);
	Log(TEXT("ask"), FString::Printf(TEXT("%d %s"), V, *Fact));
	if (X.bReal)
	{
		if (bAgain) return EAnswer::Again;
		if (!bPublic) Leaked.Add(Fact);   // 어둠에 울린 대답은 옆에서 듣는다
		return EAnswer::True;
	}
	return bPublic || Leaked.Contains(Fact) ? EAnswer::True : EAnswer::Fake;
}

bool FLLRing::Hand(int32 V)
{
	if (!Voices.IsValidIndex(V) || Voices[V].bGone || Soeun != TEXT("dark")) return false;
	const bool bReal = Voices[V].bReal;
	Log(TEXT("hand"), bReal ? TEXT("soeun") : TEXT("fake"));
	if (bReal) { Soeun = TEXT("home"); Returned(TEXT("soeun")); }
	else ++SoeunTries;
	Voices.Reset();
	return bReal;
}

void FLLRing::Repel(int32 V)
{
	if (!Voices.IsValidIndex(V) || Voices[V].bGone) return;
	Voices[V].bGone = true;
	Log(TEXT("repel"), Voices[V].bReal ? TEXT("soeun") : TEXT("fake"));
	if (Voices[V].bReal) ++SoeunTries;
}

TArray<FString> FLLRing::SoeunCalls(const TSet<FString>& Public) const
{
	TArray<FString> Out;
	for (const FString& F : Public) if (F.StartsWith(TEXT("soeun_"))) Out.Add(F);
	Out.Sort();
	for (const FString& F : Known) if (F.StartsWith(TEXT("soeun_")) && !Out.Contains(F)) Out.Add(F);
	return Out;
}

void FLLRing::Alone()
{
	if (Soeun != TEXT("dark")) return;
	Soeun = TEXT("alone");
	Log(TEXT("soeun"), TEXT("alone"));
}

// ---------- 거미 ----------

void FLLRing::RaidDone(int32 R, const FLLRaid& Raid)
{
	bRaided = true; SpiderRoad = R; Spider = Raid.Spider;
	for (const FLLRaid::FPorter& P : Raid.Porters) if (P.State == ELLPorter::Safe) Returned(P.Who);
	Log(TEXT("raid_end"), FString(Key(R)) + TEXT(" ") + Raid.Summary());
}

int32 FLLRing::SpiderOn() const { return bRaided && Spider != ELLSpider::Bound ? SpiderRoad : -1; }

FString FLLRing::OrderText() const
{
	FString Out;
	for (int32 i = 0; i < Order.Num();)
	{
		int32 j = i;
		while (j < Order.Num() && Order[j] == Order[i]) ++j;
		int32 R = 0;
		for (int32 r = 0; r < Roads; ++r) if (Order[i] == Key(r)) R = r;
		Out += (Out.IsEmpty() ? TEXT("") : TEXT(" ")) + Short(R) + FString::FromInt(j - i);
		i = j;
	}
	return Out.IsEmpty() ? TEXT("없음") : Out;
}

// ---------- 저장: 하루를 시작하는 아침에만 ----------

namespace
{
	constexpr int32 Version = 1;
	TArray<TSharedPtr<FJsonValue>> Strs(const TArray<FString>& A)
	{
		TArray<TSharedPtr<FJsonValue>> Out;
		for (const FString& S : A) Out.Add(MakeShared<FJsonValueString>(S));
		return Out;
	}
	bool ReadStrs(const TSharedPtr<FJsonObject>& O, const TCHAR* K, TArray<FString>& Out)
	{
		const TArray<TSharedPtr<FJsonValue>>* A;
		if (!O->TryGetArrayField(K, A)) return false;
		Out.Reset();
		for (const auto& V : *A) { FString S; if (!V->TryGetString(S)) return false; Out.Add(S); }
		return true;
	}
}

FString FLLRing::ToString() const
{
	const TSharedRef<FJsonObject> O = MakeShared<FJsonObject>();
	O->SetNumberField(TEXT("version"), Version);
	O->SetNumberField(TEXT("day"), Day); O->SetNumberField(TEXT("seed"), Seed);
	O->SetNumberField(TEXT("stock"), Stock); O->SetNumberField(TEXT("oil"), Oil);
	O->SetNumberField(TEXT("clock"), Clock);
	TArray<TSharedPtr<FJsonValue>> Rs;
	for (const FRoad& R : Road)
	{
		const TSharedRef<FJsonObject> X = MakeShared<FJsonObject>();
		TArray<TSharedPtr<FJsonValue>> L;
		for (const ELLLamp S : R.State) L.Add(MakeShared<FJsonValueNumber>(int32(S)));
		X->SetArrayField(TEXT("lamps"), L);
		X->SetBoolField(TEXT("met"), R.bMet); X->SetBoolField(TEXT("joined"), R.bJoined); X->SetBoolField(TEXT("tonight"), R.bTonight);
		Rs.Add(MakeShared<FJsonValueObject>(X));
	}
	O->SetArrayField(TEXT("roads"), Rs);
	O->SetArrayField(TEXT("order"), Strs(Order));
	const TSharedRef<FJsonObject> RestObj = MakeShared<FJsonObject>();
	for (const auto& P : Resting) RestObj->SetNumberField(P.Key, P.Value);
	O->SetObjectField(TEXT("resting"), RestObj);
	O->SetArrayField(TEXT("known"), Strs(Known));
	TArray<TSharedPtr<FJsonValue>> Hs;
	for (const FHollow& H : Hollows)
	{
		const TSharedRef<FJsonObject> X = MakeShared<FJsonObject>();
		X->SetNumberField(TEXT("fate"), int32(H.Fate)); X->SetNumberField(TEXT("stripped"), H.Stripped);
		X->SetArrayField(TEXT("answered"), Strs(H.Answered));
		Hs.Add(MakeShared<FJsonValueObject>(X));
	}
	O->SetArrayField(TEXT("hollows"), Hs);
	O->SetArrayField(TEXT("leaked"), Strs(Leaked.Array()));
	O->SetStringField(TEXT("soeun"), Soeun); O->SetNumberField(TEXT("soeunTries"), SoeunTries);
	O->SetNumberField(TEXT("spiderRoad"), SpiderRoad); O->SetNumberField(TEXT("spider"), int32(Spider)); O->SetBoolField(TEXT("raided"), bRaided);
	FString Out;
	FJsonSerializer::Serialize(O, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Out));
	return Out;
}

bool FLLRing::FromString(const FString& Text, FString& OutError)
{
	TSharedPtr<FJsonObject> O;
	if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), O) || !O.IsValid()) { OutError = TEXT("저장 파일이 JSON 이 아니다"); return false; }
	FLLRing G;
	int32 Ver = 0, SpiderV = 0;
	double ClockV = 0;
	if (!O->TryGetNumberField(TEXT("version"), Ver) || Ver != Version) { OutError = TEXT("저장 형식이 다르다"); return false; }
	bool bOk = O->TryGetNumberField(TEXT("day"), G.Day) && O->TryGetNumberField(TEXT("seed"), G.Seed) && O->TryGetNumberField(TEXT("stock"), G.Stock)
		&& O->TryGetNumberField(TEXT("oil"), G.Oil) && O->TryGetNumberField(TEXT("clock"), ClockV)
		&& ReadStrs(O, TEXT("order"), G.Order) && ReadStrs(O, TEXT("known"), G.Known)
		&& O->TryGetStringField(TEXT("soeun"), G.Soeun) && O->TryGetNumberField(TEXT("soeunTries"), G.SoeunTries)
		&& O->TryGetNumberField(TEXT("spiderRoad"), G.SpiderRoad) && O->TryGetNumberField(TEXT("spider"), SpiderV) && O->TryGetBoolField(TEXT("raided"), G.bRaided);
	if (!bOk || G.Day < 2 || G.Day > Days || G.Stock < 0 || G.Oil < 0 || SpiderV < 0 || SpiderV > int32(ELLSpider::Fled) || G.SpiderRoad < -1 || G.SpiderRoad >= Roads
		|| (G.Soeun != TEXT("dark") && G.Soeun != TEXT("home") && G.Soeun != TEXT("alone"))) { OutError = TEXT("저장 값이 빠졌거나 범위를 벗어났다"); return false; }
	G.Spider = ELLSpider(SpiderV); G.Clock = ClockV;
	const TArray<TSharedPtr<FJsonValue>>* Rs;
	if (!O->TryGetArrayField(TEXT("roads"), Rs) || Rs->Num() != Roads) { OutError = TEXT("길 수가 맞지 않다"); return false; }
	for (int32 r = 0; r < Roads; ++r)
	{
		const TSharedPtr<FJsonObject>* X;
		const TArray<TSharedPtr<FJsonValue>>* L;
		if (!(*Rs)[r]->TryGetObject(X) || !(*X)->TryGetArrayField(TEXT("lamps"), L) || L->Num() != Slots) { OutError = TEXT("등 개수가 맞지 않다"); return false; }
		bool bHole = false;
		for (int32 i = 0; i < Slots; ++i)
		{
			int32 V = -1;
			if (!(*L)[i]->TryGetNumber(V) || V < 0 || V > int32(ELLLamp::Out)) { OutError = TEXT("등 상태가 틀렸다"); return false; }
			// 빈 자리는 언제나 길 끝쪽에만 있다
			if (bHole && V != int32(ELLLamp::Hole)) { OutError = TEXT("빈 자리 뒤에 기둥이 있다"); return false; }
			bHole |= V == int32(ELLLamp::Hole);
			G.Road[r].State[i] = ELLLamp(V);
		}
		if (!(*X)->TryGetBoolField(TEXT("met"), G.Road[r].bMet) || !(*X)->TryGetBoolField(TEXT("joined"), G.Road[r].bJoined) || !(*X)->TryGetBoolField(TEXT("tonight"), G.Road[r].bTonight)) { OutError = TEXT("길 상태가 빠졌다"); return false; }
	}
	const TSharedPtr<FJsonObject>* RestObj;
	if (!O->TryGetObjectField(TEXT("resting"), RestObj)) { OutError = TEXT("돌아온 사람이 빠졌다"); return false; }
	for (const auto& P : (*RestObj)->Values) { int32 D = -1; if (!P.Value->TryGetNumber(D) || D < 0) { OutError = TEXT("누워 지낼 날이 틀렸다"); return false; } G.Resting.Add(P.Key, D); }
	const TArray<TSharedPtr<FJsonValue>>* Hs;
	if (!O->TryGetArrayField(TEXT("hollows"), Hs) || Hs->Num() != 2) { OutError = TEXT("빈것이 빠졌다"); return false; }
	for (int32 h = 0; h < 2; ++h)
	{
		const TSharedPtr<FJsonObject>* X;
		int32 Fate = -1;
		if (!(*Hs)[h]->TryGetObject(X) || !(*X)->TryGetNumberField(TEXT("fate"), Fate) || !(*X)->TryGetNumberField(TEXT("stripped"), G.Hollows[h].Stripped) || !ReadStrs(*X, TEXT("answered"), G.Hollows[h].Answered)
			|| Fate < 0 || Fate > int32(ELLFate::Fell) || G.Hollows[h].Stripped < 0 || G.Hollows[h].Stripped > Items) { OutError = TEXT("빈것 상태가 틀렸다"); return false; }
		G.Hollows[h].Fate = ELLFate(Fate);
		// 지난 밤의 빈것은 처분이 정해져 있어야 한다
		if (G.Day > G.Hollows[h].Night && G.Hollows[h].Fate == ELLFate::None) { OutError = TEXT("날짜와 빈것의 처분이 맞지 않다"); return false; }
	}
	TArray<FString> Leak;
	if (!ReadStrs(O, TEXT("leaked"), Leak)) { OutError = TEXT("샌 말이 빠졌다"); return false; }
	G.Leaked = TSet<FString>(Leak);
	G.Journal = MoveTemp(Journal);   // 기록은 저장에 넣지 않는다. 게임이 파일에서 다시 읽는다
	*this = MoveTemp(G);
	return true;
}

FString FLLRing::SavePath() { return FPaths::ProjectSavedDir() / TEXT("SaveGames") / TEXT("first_ring.json"); }
bool FLLRing::Write() const { return FFileHelper::SaveStringToFile(ToString(), *SavePath(), FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM); }
bool FLLRing::Read(FLLRing& Out, FString& OutError)
{
	FString Text;
	if (!FFileHelper::LoadFileToString(Text, *SavePath())) { OutError = TEXT("저장이 없다"); return false; }
	return Out.FromString(Text, OutError);
}
void FLLRing::Remove() { IFileManager::Get().Delete(*SavePath(), false, false, true); }
int32 FLLRing::PeekDay() { FLLRing G; FString E; return Read(G, E) ? G.Day : 0; }
