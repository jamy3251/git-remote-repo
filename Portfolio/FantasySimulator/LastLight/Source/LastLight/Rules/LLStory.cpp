#include "Rules/LLStory.h"
#include "Dom/JsonObject.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

using FObj = TSharedPtr<FJsonObject>;

static FString Str(const FObj& O, const TCHAR* K) { FString S; O->TryGetStringField(K, S); return S; }
static TArray<FString> Arr(const FObj& O, const TCHAR* K) { TArray<FString> A; O->TryGetStringArrayField(K, A); return A; }

static TArray<FLLLine> Lines(const TArray<TSharedPtr<FJsonValue>>& In, const FString& Speaker)
{
	TArray<FLLLine> Out;
	for (const TSharedPtr<FJsonValue>& V : In)
	{
		const FObj O = V->AsObject();
		FLLLine L;
		L.Speaker = O->HasField(TEXT("s")) ? Str(O, TEXT("s")) : Speaker;
		L.Text = Str(O, TEXT("t")); L.If = Str(O, TEXT("if"));
		L.Facts = Arr(O, TEXT("facts")); L.Leak = Arr(O, TEXT("leak"));
		O->TryGetBoolField(TEXT("shout"), L.bShout);
		Out.Add(L);
	}
	return Out;
}

bool FLLStory::Load(FString& OutError)
{
	FString Raw;
	const FString Path = FPaths::ProjectContentDir() / TEXT("Data/story.json");
	if (!FFileHelper::LoadFileToString(Raw, *Path)) { OutError = TEXT("story.json 을 읽지 못함: ") + Path; return false; }
	FObj R;
	if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Raw), R) || !R.IsValid()) { OutError = TEXT("story.json 형식 오류"); return false; }

	for (const auto& P : R->GetObjectField(TEXT("speakers"))->Values) Names.Add(FString(P.Key), Str(P.Value->AsObject(), TEXT("name")));
	for (const auto& P : R->GetObjectField(TEXT("facts"))->Values)
	{
		const FObj O = P.Value->AsObject();
		FLLFact F;
		F.Id = FString(P.Key); F.Who = Str(O, TEXT("who")); F.Topic = Str(O, TEXT("topic"));
		F.Call = Str(O, TEXT("call")); F.CallSound = Str(O, TEXT("sound"));
		F.True = Str(O, TEXT("true")); F.TrueSound = Str(O, TEXT("trueSound"));
		F.Again = Str(O, TEXT("again")); F.AgainSound = Str(O, TEXT("againSound"));
		F.Fake = Str(O, TEXT("fake")); F.FakeSound = Str(O, TEXT("fakeSound"));
		F.Recap = Str(O, TEXT("recap")); F.RecapBy = O->HasField(TEXT("recapBy")) ? Str(O, TEXT("recapBy")) : TEXT("boran");
		O->TryGetBoolField(TEXT("public"), F.bPublic);
		Facts.Add(F.Id, F);
	}
	for (const auto& P : R->GetObjectField(TEXT("road"))->Values)
	{
		const FObj O = P.Value->AsObject();
		FLLRoad D;
		D.Far = Arr(O, TEXT("far")); D.Taken = Arr(O, TEXT("taken")); D.Walk = Arr(O, TEXT("walk"));
		D.Glare = Str(O, TEXT("glare")); D.GlareFake = Str(O, TEXT("glareFake")); D.TakenFake = Str(O, TEXT("takenFake")); D.Left = Str(O, TEXT("left"));
		D.Doubt = Str(O, TEXT("doubt")); D.DoubtOk = Str(O, TEXT("doubtOk")); D.DoubtBad = Str(O, TEXT("doubtBad")); D.DoubtFake = Str(O, TEXT("doubtFake"));
		Road.Add(FString(P.Key), D);
	}
	for (const auto& V : R->GetArrayField(TEXT("evenings")))
	{
		const FObj O = V->AsObject();
		FLLEvening E;
		E.Title = Str(O, TEXT("title")); E.Note = Str(O, TEXT("note"));
		for (const auto& P : O->GetObjectField(TEXT("who"))->Values) E.Who.Add(FString(P.Key), Lines(P.Value->AsArray(), FString(P.Key)));
		Evenings.Add(E);
	}
	for (const auto& P : R->GetObjectField(TEXT("home"))->Values) Home.Add(FString(P.Key), Lines(P.Value->AsArray(), TEXT("")));
	Rescue = Lines(R->GetArrayField(TEXT("rescue")), TEXT(""));
	return Evenings.Num() == 3;
}

bool FLLStory::LoadRoad(TMap<FString, TArray<FLLLine>>& OutBook, FString& OutError)
{
	FString Raw;
	FObj R;
	if (!FFileHelper::LoadFileToString(Raw, *(FPaths::ProjectContentDir() / TEXT("Data/road.json"))) || !FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Raw), R) || !R.IsValid()) { OutError = TEXT("road.json 을 읽지 못함"); return false; }
	for (const auto& P : R->GetObjectField(TEXT("facts"))->Values)
	{
		const FObj O = P.Value->AsObject();
		FLLFact F;
		F.Id = FString(P.Key); F.Who = Str(O, TEXT("who")); F.Topic = Str(O, TEXT("topic")); F.Call = Str(O, TEXT("call")); F.True = Str(O, TEXT("true"));
		Facts.Add(F.Id, F);
	}
	for (const auto& P : R->GetObjectField(TEXT("lines"))->Values) OutBook.Add(FString(P.Key), Lines(P.Value->AsArray(), FString()));
	return OutBook.Num() > 0;
}

bool FLLStory::LoadRing(TMap<FString, TArray<FLLLine>>& OutBook, FString& OutError)
{
	FString Raw;
	FObj R;
	if (!FFileHelper::LoadFileToString(Raw, *(FPaths::ProjectContentDir() / TEXT("Data/ring.json"))) || !FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Raw), R) || !R.IsValid()) { OutError = TEXT("ring.json 을 읽지 못함"); return false; }
	for (const auto& P : R->GetObjectField(TEXT("facts"))->Values)
	{
		const FObj O = P.Value->AsObject();
		FLLFact F;
		F.Id = FString(P.Key); F.Who = Str(O, TEXT("who")); F.Topic = Str(O, TEXT("topic")); F.Call = Str(O, TEXT("call")); F.True = Str(O, TEXT("true"));
		Facts.Add(F.Id, F);
	}
	for (const auto& P : R->GetObjectField(TEXT("lines"))->Values)
	{
		FString Key(P.Key), Left, Who;
		if (!Key.Split(TEXT("_"), &Left, &Who, ESearchCase::CaseSensitive, ESearchDir::FromEnd) || !Names.Contains(Who)) Who.Reset();
		OutBook.Add(Key, Lines(P.Value->AsArray(), Who));
	}
	for (const auto& P : OutBook)
		for (const FLLLine& L : P.Value)
			if (!L.Speaker.IsEmpty() && L.Speaker != TEXT("나") && !Names.Contains(L.Speaker)) { OutError = TEXT("ring.json: 모르는 사람 ") + L.Speaker + TEXT(" in ") + P.Key; return false; }
	return OutBook.Num() > 0;
}

FString FLLStory::VoiceId(const FString& Speaker, const FString& Text)
{
	const FTCHARToUTF8 U(*(Speaker + TEXT("|") + Text));
	uint32 H = 0x811c9dc5u;
	for (int32 i = 0; i < U.Length(); ++i) H = (H ^ static_cast<uint8>(U.Get()[i])) * 0x01000193u;
	return FString::Printf(TEXT("V_%08x"), H);
}
