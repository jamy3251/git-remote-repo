#include "Rules/LLSave.h"
#include "Dom/JsonObject.h"
#include "HAL/FileManager.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonWriter.h"

namespace
{
	constexpr int32 Version = 1;
	TArray<TSharedPtr<FJsonValue>> Strings(const TArray<FString>& A)
	{
		TArray<TSharedPtr<FJsonValue>> Out;
		for (const FString& S : A) Out.Add(MakeShared<FJsonValueString>(S));
		return Out;
	}
	bool ReadStrings(const TSharedPtr<FJsonObject>& O, const TCHAR* Key, TArray<FString>& Out)
	{
		const TArray<TSharedPtr<FJsonValue>>* A;
		if (!O->TryGetArrayField(Key, A)) return false;
		Out.Reset();
		for (const auto& V : *A) { FString S; if (!V->TryGetString(S)) return false; Out.Add(S); }
		return true;
	}
}

FString FLLSave::ToString() const
{
	const TSharedRef<FJsonObject> O = MakeShared<FJsonObject>();
	O->SetNumberField(TEXT("version"), Version);
	O->SetNumberField(TEXT("day"), Day);
	O->SetNumberField(TEXT("seed"), Seed);
	O->SetNumberField(TEXT("bendFrom"), BendFrom);
	O->SetNumberField(TEXT("bendAmp"), BendAmp);
	O->SetBoolField(TEXT("lookedBack"), bLookedBack);
	O->SetStringField(TEXT("journal"), JournalFile);
	const FLLLamps& R = Rules;
	TArray<TSharedPtr<FJsonValue>> State;
	for (const ELLLamp S : R.State) State.Add(MakeShared<FJsonValueNumber>(int32(S)));
	O->SetArrayField(TEXT("lamps"), State);
	O->SetNumberField(TEXT("stock"), R.Stock); O->SetNumberField(TEXT("cart"), R.Cart); O->SetNumberField(TEXT("trips"), R.Trips);
	O->SetNumberField(TEXT("oil"), R.Oil); O->SetNumberField(TEXT("stripped"), R.Stripped); O->SetNumberField(TEXT("fate"), int32(R.Fate));
	O->SetNumberField(TEXT("clock"), R.Clock);
	O->SetStringField(TEXT("told"), R.Told);
	O->SetArrayField(TEXT("known"), Strings(R.Known));
	O->SetArrayField(TEXT("answered"), Strings(R.Answered));
	FString Out;
	FJsonSerializer::Serialize(O, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Out));
	return Out;
}

bool FLLSave::FromString(const FString& Text, FString& OutError)
{
	TSharedPtr<FJsonObject> O;
	if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), O) || !O.IsValid()) { OutError = TEXT("저장 파일이 JSON 이 아니다"); return false; }
	FLLSave S;
	int32 Ver = 0, Fate = -1;
	double Clock = 0;
	if (!O->TryGetNumberField(TEXT("version"), Ver) || Ver != Version) { OutError = TEXT("저장 형식이 다르다"); return false; }
	if (!O->TryGetNumberField(TEXT("day"), S.Day) || (S.Day != 2 && S.Day != 3)) { OutError = TEXT("날짜가 없다"); return false; }
	FLLLamps& R = S.Rules;
	const TArray<TSharedPtr<FJsonValue>>* Lamps;
	if (!O->TryGetArrayField(TEXT("lamps"), Lamps) || Lamps->Num() != FLLLamps::Slots) { OutError = TEXT("등 개수가 맞지 않다"); return false; }
	for (int32 i = 0; i < FLLLamps::Slots; ++i)
	{
		int32 V = -1;
		if (!(*Lamps)[i]->TryGetNumber(V) || V < 0 || V > int32(ELLLamp::Out)) { OutError = TEXT("등 상태가 틀렸다"); return false; }
		R.State[i] = ELLLamp(V);
	}
	bool bOk = O->TryGetNumberField(TEXT("seed"), S.Seed) && O->TryGetNumberField(TEXT("bendFrom"), S.BendFrom) && O->TryGetNumberField(TEXT("bendAmp"), S.BendAmp)
		&& O->TryGetBoolField(TEXT("lookedBack"), S.bLookedBack) && O->TryGetStringField(TEXT("journal"), S.JournalFile)
		&& O->TryGetNumberField(TEXT("stock"), R.Stock) && O->TryGetNumberField(TEXT("cart"), R.Cart) && O->TryGetNumberField(TEXT("trips"), R.Trips)
		&& O->TryGetNumberField(TEXT("oil"), R.Oil) && O->TryGetNumberField(TEXT("stripped"), R.Stripped) && O->TryGetNumberField(TEXT("fate"), Fate)
		&& O->TryGetNumberField(TEXT("clock"), Clock) && O->TryGetStringField(TEXT("told"), R.Told)
		&& ReadStrings(O, TEXT("known"), R.Known) && ReadStrings(O, TEXT("answered"), R.Answered);
	if (!bOk || Fate < 0 || Fate > int32(ELLFate::Fell) || R.Stock < 0 || R.Stock > FLLLamps::Slots || R.Oil < 0 || R.Stripped < 0 || R.Stripped > FLLLamps::Items)
	{ OutError = TEXT("저장 값이 빠졌거나 범위를 벗어났다"); return false; }
	R.Fate = ELLFate(Fate);
	R.Clock = Clock;
	// 하루의 시작에는 어깨에 멘 기둥도, 진행 중인 실랑이도 없다
	R.bShoulder = false;
	if ((S.Day == 3) != (R.Fate != ELLFate::None)) { OutError = TEXT("날짜와 빈것의 처분이 맞지 않다"); return false; }
	*this = MoveTemp(S);
	return true;
}

FString FLLSave::Path() { return FPaths::ProjectSavedDir() / TEXT("SaveGames") / TEXT("first_light.json"); }

bool FLLSave::Write() const
{
	return FFileHelper::SaveStringToFile(ToString(), *Path(), FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
}

bool FLLSave::Read(FLLSave& Out, FString& OutError)
{
	FString Text;
	if (!FFileHelper::LoadFileToString(Text, *Path())) { OutError = TEXT("저장이 없다"); return false; }
	return Out.FromString(Text, OutError);
}

void FLLSave::Remove() { IFileManager::Get().Delete(*Path(), false, false, true); }

int32 FLLSave::PeekDay()
{
	FLLSave S; FString E;
	return Read(S, E) ? S.Day : 0;
}
